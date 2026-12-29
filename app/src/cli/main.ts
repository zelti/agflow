#!/usr/bin/env bun
// agflow command line. Talks to the local service; `agflow serve` starts it.

import { parseArgs } from "node:util";
import { AGENTS } from "../shared/agents.ts";
import type { AgentKind, PermissionRequest, Project, QuotaSnapshot, SessionInfo, StoredEvent } from "../shared/types.ts";
import { call, DaemonError, follow } from "./client.ts";

const HELP = `agflow: run Claude Code and Antigravity sessions for your agflow projects

  agflow init <path> [--dry-run]        install the project kit into a project (runs install.sh)
  agflow update <path>                  update a project's kit (runs update.sh)
  agflow hook guard [agent]             run the PreToolUse command guard (stdin JSON → stdout JSON)
  agflow kit status                     global kit version and pending updates per project
  agflow kit install                    install or refresh the global kit (runs install-kit.sh)
  agflow kit update [<project>|--all] [--no-merge]
                                        open a kit-update PR for one or all projects

  agflow serve [--port 7777] [--tailscale] [--tailscale-port 8443]
                                        start the service; the web app listens on 127.0.0.1:<port>,
                                        --tailscale also publishes it on your tailnet over HTTPS, at
                                        https://<machine>.<tailnet>.ts.net:8443 (not 443, which local
                                        web servers need)
  agflow password                       set the web app's password
  agflow terminal enable                turn on the phone's terminal (your herdr session in the panel) and
                                        open 15 minutes to register the phone's passkey in Settings
  agflow terminal disable [--forget]    turn it off (--forget also drops the registered passkeys)
  agflow terminal status
  agflow status                         projects, live sessions, pending permissions, quota
  agflow install-service [--port 7777] [--tailscale] [--tailscale-port 8443] [--print]
                                        run agflow as a systemd user service with those serve options
                                        (--print shows the unit)
  agflow uninstall-service

  agflow project add <path> [--name n]  register a project (a folder with .agflow.conf)
  agflow project list | remove <name>
  agflow tickets <project>              tickets available on the board
  agflow ticket <project> <command> …   run the project's own .agflow/crew ticket (crew ticket help),
                                        e.g. agflow ticket shop new --number "Title" "Body"

  agflow ask <project> "<question>"     free chat about the project (read-only); continues the open chat
  agflow plan <project> <ticket>        plan a ticket (read-only); the plan is saved as a ticket comment
  agflow run <project> <ticket>         take the ticket and start a worker in its worktree
     options: --agent agy|claude  --model <id>  --effort <level>
     without --agent/--model, plan and run use the balancer's suggestion (see agflow suggest)
  agflow suggest <project> <ticket>     who should plan and build it, from its estimate and the quota left
  agflow handoff <session> --agent <a> --model <id>
                                        a paused ticket session goes on with another agent, same worktree

  agflow sessions                       live and recent sessions
  agflow attach <session>               live chat: type to send a message, Ctrl-C to detach
  agflow say <session> "<message>"      send one message
  agflow approve <request> [--always]   answer a permission request
  agflow deny <request>
  agflow cancel <session>               stop the current turn
  agflow release <session>              close the session, to continue it in the agent's own app
`;

const dim = (s: string) => (process.stdout.isTTY ? `\x1b[2m${s}\x1b[0m` : s);
const bold = (s: string) => (process.stdout.isTTY ? `\x1b[1m${s}\x1b[0m` : s);
const yellow = (s: string) => (process.stdout.isTTY ? `\x1b[33m${s}\x1b[0m` : s);
const red = (s: string) => (process.stdout.isTTY ? `\x1b[31m${s}\x1b[0m` : s);

async function main(argv: string[]): Promise<void> {
  // Hook fast path: runs on every tool call without touching the daemon or parseArgs.
  if (argv[0] === "hook" && argv[1] === "guard") {
    const { runGuardHook } = await import("../hooks/cli.ts");
    process.exit(runGuardHook(argv[2]));
  }
  if (argv[0] === "hook" && argv[1] === "stop") {
    const { runStopHook } = await import("../hooks/stop.ts");
    process.exit(runStopHook(argv[2]));
  }
  // The kit's TypeScript commands (crew ticket …), forwarded by the project's .agflow/crew.
  if (argv[0] === "crew") {
    const { runCrew } = await import("../kit/crew.ts");
    process.exit(await runCrew(argv.slice(1)));
  }
  // Kit installer commands (sync, init, global): run directly without the daemon.
  if (argv[0] === "kit" && (argv[1] === "sync" || argv[1] === "init" || argv[1] === "global")) {
    const { runGlobalCli, runInitCli, runSyncCli } = await import("../kit/install/cli.ts");
    if (argv[1] === "sync") process.exit(runSyncCli(argv.slice(2)));
    if (argv[1] === "init") process.exit(runInitCli(argv.slice(2)));
    process.exit(runGlobalCli(argv.slice(2)));
  }
  // init and update pass every argument (--dry-run, --yes…) through to the kit's scripts.
  if (argv[0] === "init" || argv[0] === "update") {
    const { runKit } = await import("./kit.ts");
    process.exit(runKit(argv[0] === "init" ? "install.sh" : "update.sh", argv.slice(1)));
  }
  // ticket passes everything after the project name through to the project's crew.
  if (argv[0] === "ticket" && argv[1] && !argv[1].startsWith("-")) {
    const project = (await call<Project[]>("GET", "/projects")).find((p) => p.name === argv[1]);
    if (!project) throw new DaemonError(`no project ${argv[1]}; see agflow project list`);
    const { runCrewTicket } = await import("./kit.ts");
    process.exit(runCrewTicket(project.path, argv.slice(2)));
  }
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      agent: { type: "string" },
      model: { type: "string" },
      effort: { type: "string" },
      name: { type: "string" },
      always: { type: "boolean" },
      all: { type: "boolean" },
      forget: { type: "boolean" },
      "no-merge": { type: "boolean" },
      print: { type: "boolean" },
      port: { type: "string" },
      tailscale: { type: "boolean" },
      "tailscale-port": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command = "status", ...args] = positionals;
  const modelFlags = {
    ...(values.agent ? { agent: values.agent } : {}),
    ...(values.model ? { model: values.model } : {}),
    ...(values.effort ? { effort: values.effort } : {}),
  };
  if (values.help || command === "help") return void console.log(HELP);

  switch (command) {
    case "serve": {
      const { serve } = await import("../daemon/main.ts");
      return serve({
        ...(values.port ? { port: Number(values.port) } : {}),
        tailscale: values.tailscale === true,
        ...(values["tailscale-port"] ? { tailscalePort: Number(values["tailscale-port"]) } : {}),
      });
    }
    case "status":
      return status();
    case "password":
      return setPassword();
    case "terminal":
      return terminalCommand(args, values.forget === true);
    case "install-service": {
      const { installService } = await import("./service.ts");
      const serveArgs = [
        ...(values.port ? ["--port", String(Number(values.port))] : []),
        ...(values.tailscale ? ["--tailscale"] : []),
        ...(values["tailscale-port"] ? ["--tailscale-port", String(Number(values["tailscale-port"]))] : []),
      ];
      return installService(values.print === true, serveArgs);
    }
    case "uninstall-service": {
      const { uninstallService } = await import("./service.ts");
      return uninstallService();
    }
    case "project":
      return project(args, values.name);
    case "kit":
      return kitCommand(args, { all: values.all === true, noMerge: values["no-merge"] === true });
    case "tickets": {
      const tickets = await call<{ number: number; title: string; state: string }[]>("GET", `/projects/${need(args[0], "project")}/tickets`);
      for (const t of tickets) console.log(`#${t.number}  ${t.title}  ${dim(t.state)}`);
      if (tickets.length === 0) console.log("No tickets available.");
      return;
    }
    case "ask": {
      const projectName = need(args[0], "project");
      const text = need(args.slice(1).join(" ") || undefined, "question");
      const open = (await call<SessionInfo[]>("GET", "/sessions")).find(
        (s) => s.project === projectName && s.role === "chat" && (s.state === "idle" || s.state === "running" || s.state === "waiting-permission"),
      );
      if (open && !values.agent && !values.model) {
        const after = await lastSeq(open.id);
        await call("POST", `/sessions/${open.id}/prompt`, { text });
        return showTurn(open.id, after);
      }
      const info = await call<SessionInfo>("POST", "/sessions", { project: projectName, role: "chat", prompt: text, ...modelFlags });
      announce(info);
      return showTurn(info.id, 0);
    }
    case "suggest": {
      const projectName = need(args[0], "project");
      const ticket = Number.parseInt(need(args[1], "ticket number"), 10);
      type Line = { line: string; reasons: string[]; choice: { agent: string; model: string; effort?: string } } | null;
      const s = await call<{ estimate?: { size: string; risk: string }; planner: Line; worker: Line }>(
        "GET",
        `/projects/${projectName}/tickets/${ticket}/suggest`,
      );
      console.log(s.estimate ? `Estimate: ${s.estimate.size}, risk ${s.estimate.risk}` : dim("No estimate yet (plan the ticket first)."));
      for (const [label, line] of [["Plan", s.planner], ["Build", s.worker]] as const) {
        if (!line) console.log(`${label}: ${yellow("every pool is in reserve or excluded; pick one with --agent/--model")}`);
        else {
          const effort = line.choice.effort ? ` --effort ${line.choice.effort}` : "";
          console.log(`${bold(label)}: ${line.line}\n  ${dim(line.reasons.join("; "))}\n  ${dim(`--agent ${line.choice.agent} --model ${line.choice.model}${effort}`)}`);
        }
      }
      return;
    }
    case "handoff": {
      if (!values.agent || !values.model) throw new DaemonError("handoff needs --agent and --model");
      const info = await call<SessionInfo>("POST", `/sessions/${need(args[0], "session")}/handoff`, modelFlags);
      announce(info);
      console.log(`Ticket #${info.ticket} goes on in session ${info.id}, in the same worktree.`);
      return;
    }
    case "plan":
    case "run": {
      const projectName = need(args[0], "project");
      const ticket = Number.parseInt(need(args[1], "ticket number"), 10);
      if (!Number.isInteger(ticket) || ticket <= 0) throw new DaemonError("the ticket must be a number");
      // Run from inside an agflow session (a coordinator): that session is told when this one ends its turn,
      // so the command returns at once instead of following the turn.
      const parent = process.env.AF_SESSION_ID;
      const info = await call<SessionInfo>("POST", "/sessions", {
        project: projectName,
        role: command === "plan" ? "planner" : "worker",
        ticket,
        ...modelFlags,
        ...(parent ? { parent } : {}),
      });
      announce(info);
      if (parent) {
        console.log(`Started ${info.role} session ${info.id} for ticket #${ticket}. agflow will tell you here when its turn ends.`);
        return;
      }
      return showTurn(info.id, 0);
    }
    case "sessions": {
      for (const s of await call<SessionInfo[]>("GET", "/sessions")) console.log(sessionLine(s));
      return;
    }
    case "attach":
      return attach(need(args[0], "session"));
    case "say": {
      const id = need(args[0], "session");
      const after = await lastSeq(id);
      await call("POST", `/sessions/${id}/prompt`, { text: need(args.slice(1).join(" ") || undefined, "message") });
      return showTurn(id, after);
    }
    case "approve":
    case "deny": {
      const decision = command === "deny" ? "deny" : values.always ? "allow-always" : "allow";
      const result = await call<{ option: string }>("POST", `/permissions/${need(args[0], "request id")}`, { decision });
      console.log(`Answered: ${result.option}`);
      return;
    }
    case "cancel":
      await call("POST", `/sessions/${need(args[0], "session")}/cancel`);
      console.log("Asked the agent to stop the current turn.");
      return;
    case "release": {
      const r = await call<{ agent: AgentKind; acpSessionId?: string; cwd: string }>("POST", `/sessions/${need(args[0], "session")}/release`);
      console.log("Session closed. To continue it in the agent's own app:");
      if (r.acpSessionId) {
        console.log(`  ${AGENTS[r.agent].resumeCommand(r.cwd, r.acpSessionId)}`);
      }
      return;
    }
    default:
      throw new DaemonError(`unknown command ${command}; see agflow help`);
  }
}

function need(value: string | undefined, what: string): string {
  if (!value) throw new DaemonError(`missing ${what}; see agflow help`);
  return value;
}

async function status(): Promise<void> {
  const s = await call<{ projects: Project[]; sessions: SessionInfo[]; permissions: PermissionRequest[]; quota: QuotaSnapshot[] }>("GET", "/status");
  console.log(bold("Projects"));
  for (const p of s.projects) console.log(`  ${p.name}  ${dim(p.path)}  ${dim(p.board)}`);
  if (s.projects.length === 0) console.log(dim("  none: agflow project add <path>"));
  console.log(bold("Sessions"));
  for (const x of s.sessions) console.log("  " + sessionLine(x));
  if (s.sessions.length === 0) console.log(dim("  none running"));
  if (s.permissions.length > 0) {
    console.log(bold(yellow("Waiting for you")));
    for (const p of s.permissions) printPermission(p);
  }
  if (s.quota.length > 0) {
    console.log(bold("Quota left"));
    for (const q of s.quota) console.log(`  ${q.pool.padEnd(12)} 5h ${pct(q.fiveHourRemaining)}  week ${pct(q.weeklyRemaining)}  ${dim(new Date(q.readAt).toTimeString().slice(0, 5))}`);
  }
}

/** The phone's terminal: on, off, and who can open it. Only from here (the socket), never from the panel. */
async function terminalCommand(args: string[], forget: boolean): Promise<void> {
  const [what] = args;
  if (what === "enable") {
    const { pairingUntil } = await call<{ pairingUntil: string }>("POST", "/terminal/enable", {});
    console.log("The phone's terminal is on.");
    console.log(`Until ${new Date(pairingUntil).toLocaleTimeString()} you can register a phone: in the panel, Settings → Terminal → Register this phone.`);
    return;
  }
  if (what === "disable") {
    await call("POST", "/terminal/disable", { forget });
    console.log(forget ? "The phone's terminal is off, and its passkeys are forgotten." : "The phone's terminal is off.");
    return;
  }
  if (what === "status" || !what) {
    const s = await call<{ enabled: boolean; pairing: boolean; passkeys: { label: string; rpId: string; createdAt: string }[] }>("GET", "/terminal/status");
    console.log(`Terminal: ${s.enabled ? "on" : "off"}${s.pairing ? " (a phone can be registered now)" : ""}`);
    for (const p of s.passkeys) console.log(`  ${p.label} · ${p.rpId} · ${p.createdAt.slice(0, 10)}`);
    if (!s.passkeys.length) console.log(dim("  no phone registered"));
    return;
  }
  throw new DaemonError("usage: agflow terminal enable | disable [--forget] | status");
}

/** Reads the password twice without echo and hands it to the running service (or writes it directly). */
async function setPassword(): Promise<void> {
  // One reader for both questions: leaving a `for await` over the console closes stdin for the second.
  const lines = console[Symbol.asyncIterator]();
  const ask = async (label: string) => {
    process.stdout.write(label);
    const tty = Bun.spawnSync(["stty", "-echo"], { stdin: "inherit" });
    try {
      const next = await lines.next();
      return next.done ? "" : next.value;
    } finally {
      if (tty.exitCode === 0) Bun.spawnSync(["stty", "echo"], { stdin: "inherit" });
      process.stdout.write("\n");
    }
  };
  let first: string;
  let again: string;
  try {
    first = await ask("New password (10+ characters): ");
    if (first.length < 10) throw new DaemonError("the password needs at least 10 characters");
    again = await ask("Repeat it: ");
  } finally {
    // Release stdin, or the open reader keeps the process waiting for more input.
    await lines.return?.();
    process.stdin.pause();
  }
  if (again !== first) throw new DaemonError("the passwords do not match");
  try {
    await call("POST", "/password", { password: first });
  } catch (error) {
    if (!(error instanceof DaemonError) || !/not running|does not answer/.test(error.message)) throw error;
    const { FileAuth } = await import("../daemon/auth.ts");
    await new FileAuth().setPassword(first);
  }
  console.log("Password set. Open web sessions were closed.");
}

async function project(args: string[], name: string | undefined): Promise<void> {
  const [sub = "list", target] = args;
  if (sub === "add") {
    const p = await call<Project>("POST", "/projects", { path: need(target, "path"), ...(name ? { name } : {}) });
    console.log(`Added ${p.name}: ${p.path} (board ${p.board})`);
  } else if (sub === "remove") {
    await call("DELETE", `/projects/${need(target, "project name")}`);
    console.log("Removed.");
  } else {
    for (const p of await call<Project[]>("GET", "/projects")) console.log(`${p.name}  ${dim(p.path)}  ${dim(p.board)}`);
  }
}

async function kitCommand(args: string[], flags: { all: boolean; noMerge: boolean }): Promise<void> {
  const [sub = "status", target] = args;
  if (sub === "status") {
    const data = await call<{
      installed?: string;
      latest?: string;
      projects: { name: string; layout: "repo" | "global"; version?: string; min?: string; needsUpdate: boolean }[];
    }>("GET", "/kit");
    console.log(bold("Global kit"));
    console.log(`  installed: ${data.installed ?? dim("none")}   latest: ${data.latest ?? dim("unknown")}`);
    console.log(bold("Projects"));
    if (data.projects.length === 0) console.log(dim("  none"));
    for (const p of data.projects) {
      const detail = p.layout === "global" ? `global (min ${p.min ?? "?"})` : `repo (${p.version ?? "?"})`;
      const state = p.needsUpdate ? yellow("update pending") : dim("up to date");
      console.log(`  ${p.name.padEnd(18)} ${detail.padEnd(22)} ${state}`);
    }
    return;
  }

  if (sub === "install") {
    let result: { installed?: string; path: string };
    try {
      result = await call<{ installed?: string; path: string }>("POST", "/kit/install");
    } catch (error) {
      if (!(error instanceof DaemonError) || !/not running|does not answer/.test(error.message)) throw error;
      const { installGlobalKit } = await import("../daemon/kit.ts");
      result = await installGlobalKit();
    }
    console.log(`Installed kit ${result.installed ?? ""} at ${result.path}`.trim());
    return;
  }

  if (sub === "update") {
    const names = flags.all
      ? (await call<Project[]>("GET", "/projects")).map((p) => p.name)
      : [need(target, "project name (or --all)")];
    if (names.length === 0) {
      console.log("No projects registered.");
      return;
    }
    let failed = 0;
    for (const name of names) {
      const res = await call<{ project: string; status: "up-to-date" | "pr" | "error"; url?: string; message?: string }>(
        "POST",
        `/projects/${encodeURIComponent(name)}/kit-update`,
        { ...(flags.noMerge ? { noMerge: true } : {}) },
      );
      if (res.status === "up-to-date") {
        console.log(`${res.project}: ${dim("up to date")}`);
      } else if (res.status === "pr") {
        const note = res.message ? ` ${yellow(`(${res.message})`)}` : "";
        console.log(`${res.project}: PR ${res.url ?? ""}${note}`);
      } else {
        failed++;
        console.log(`${res.project}: ${red(res.message ?? "error")}`);
      }
    }
    if (failed > 0) process.exit(1);
    return;
  }

  throw new DaemonError(`unknown kit subcommand ${sub}; expected status, install or update`);
}

function pct(fraction: number): string {
  return `${Math.round(fraction * 100)}%`.padStart(4);
}

function sessionLine(s: SessionInfo): string {
  const ticket = s.ticket ? ` #${s.ticket}` : "";
  return `${bold(s.id)}  ${s.project}${ticket}  ${s.role}  ${s.choice.agent}/${s.choice.model}  ${s.state}`;
}

function announce(info: SessionInfo): void {
  console.log(dim(`session ${info.id} · ${info.choice.agent}/${info.choice.model} · ${info.cwd}`));
}

function printPermission(p: PermissionRequest): void {
  console.log(yellow(`  ? ${p.title}`) + dim(`  (session ${p.sessionId})`));
  console.log(`    agflow approve ${p.id}   ·   agflow approve ${p.id} --always   ·   agflow deny ${p.id}`);
}

async function lastSeq(sessionId: string): Promise<number> {
  return (await call<{ lastSeq: number }>("GET", `/sessions/${sessionId}`)).lastSeq;
}

/** Prints events, mid-turn included, and returns when the turn ends. */
function showTurn(sessionId: string, after: number): Promise<void> {
  const render = renderer();
  return follow(sessionId, render, { after, until: (e) => e.event.type === "turn-end" }).then(() => render.end());
}

function renderer(): ((e: StoredEvent) => void) & { end(): void } {
  let midLine = false;
  const line = (text: string) => {
    if (midLine) process.stdout.write("\n");
    midLine = false;
    console.log(text);
  };
  const render = (e: StoredEvent) => {
    const ev = e.event;
    switch (ev.type) {
      case "agent-text":
        process.stdout.write(ev.text);
        midLine = !ev.text.endsWith("\n");
        break;
      case "tool":
        if (ev.status === "in_progress" || ev.status === "pending" || ev.status === undefined) break;
        line(dim(`  · ${ev.title || ev.kind || "tool"} ${ev.status === "completed" ? "" : `(${ev.status})`}`));
        break;
      case "permission":
        line(yellow(`? ${ev.title}`));
        line(`  agflow approve ${ev.requestId}   ·   agflow deny ${ev.requestId}`);
        break;
      case "permission-resolved":
        line(dim(`  answered: ${ev.outcome}`));
        break;
      case "error":
        line(red(`! ${ev.message}`));
        break;
      case "user":
        line(bold(`> ${[ev.text, ...(ev.images ?? []).map(() => "[image]")].filter(Boolean).join(" ")}`));
        break;
      case "turn-end":
        line(dim(`— ${ev.stopReason}`));
        break;
      case "state":
        if (ev.state === "closed" || ev.state === "failed") line(dim(`— session ${ev.state}`));
        break;
      default:
        break;
    }
  };
  return Object.assign(render, { end: () => midLine && process.stdout.write("\n") });
}

async function attach(sessionId: string): Promise<void> {
  const info = await call<SessionInfo & { permissions: PermissionRequest[] }>("GET", `/sessions/${sessionId}`);
  console.log(dim(`attached to ${sessionLine(info)} · type a message and press Enter · Ctrl-C detaches (the session keeps running)`));
  const controller = new AbortController();
  process.on("SIGINT", () => {
    controller.abort();
    console.log(dim("\ndetached"));
    process.exit(0);
  });
  const render = renderer();
  const streaming = follow(sessionId, render, { signal: controller.signal });
  for await (const input of console) {
    const text = input.trim();
    if (!text) continue;
    try {
      await call("POST", `/sessions/${sessionId}/prompt`, { text });
    } catch (error) {
      console.log(red(`! ${error instanceof Error ? error.message : String(error)}`));
    }
  }
  await streaming;
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(red(`agflow: ${error instanceof Error ? error.message : String(error)}`));
  process.exit(1);
});
