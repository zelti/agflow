// `agflow install-service` / `uninstall-service`: a systemd user service, so agflow starts with the session
// and keeps running when the terminal closes.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { claudeAcpPath } from "../daemon/agents/index.ts";

const UNIT = "agflow.service";

function unitPath(): string {
  const base = process.env.XDG_CONFIG_HOME ?? join(process.env.HOME ?? homedir(), ".config");
  return join(base, "systemd", "user", UNIT);
}

/** How to start this same agflow: the compiled binary, or bun plus the entry file in a checkout. */
function execStart(serveArgs: string[]): string {
  const entry = process.argv[1];
  const compiled = !entry || entry.startsWith("/$bunfs/") || resolve(entry) === process.execPath;
  const parts = compiled ? [process.execPath, "serve"] : [process.execPath, resolve(entry), "serve"];
  return [...parts, ...serveArgs].map(quote).join(" ");
}

function quote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `"${value.replace(/(["\\$`])/g, "\\$1")}"`;
}

/**
 * The unit. Deliberately without hardening options (NoNewPrivileges, PrivateUsers, ProtectSystem…):
 * they break Antigravity's sandbox and the access to Docker and other tools the agents run.
 */
export function renderUnit(serveArgs: string[] = []): string {
  // User services don't see the login shell's PATH (~/.local/bin, pnpm): write it out. Skip temporary folders.
  const path = (process.env.PATH ?? "")
    .split(":")
    .filter((dir, i, all) => dir && all.indexOf(dir) === i && !dir.startsWith("/tmp/") && !dir.includes("/rm-guard/") && !dir.includes("/node_modules/"))
    .join(":");
  const env = [`PATH=${path}`, `HOME=${process.env.HOME ?? homedir()}`];
  const claude = claudeAcpPath();
  if (claude) env.push(`AGFLOW_CLAUDE_ACP=${claude}`);
  else console.error("note: claude-agent-acp not found, so Claude sessions won't start until you install it and reinstall the service.");
  if (process.env.AGFLOW_HOME) env.push(`AGFLOW_HOME=${process.env.AGFLOW_HOME}`);
  return `[Unit]
Description=agflow: Claude Code and Antigravity sessions for agflow projects

[Service]
Type=simple
ExecStart=${execStart(serveArgs)}
${env.map((e) => `Environment=${quote(e)}`).join("\n")}
Restart=on-failure
RestartSec=5
# Time to close the agent sessions cleanly.
TimeoutStopSec=15
KillMode=mixed

[Install]
WantedBy=default.target
`;
}

function systemctl(...args: string[]): void {
  const result = spawnSync("systemctl", ["--user", ...args], { stdio: "inherit" });
  if (result.status !== 0) throw new Error(`systemctl --user ${args.join(" ")} failed`);
}

/** `serveArgs` are passed on to `agflow serve`, e.g. ["--tailscale"]. */
export function installService(print: boolean, serveArgs: string[] = []): void {
  const unit = renderUnit(serveArgs);
  if (print) return void process.stdout.write(unit);
  const path = unitPath();
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, unit);
  systemctl("daemon-reload");
  systemctl("enable", "--now", UNIT);
  console.log(`Installed and started ${path}`);
  console.log("Logs: journalctl --user -u agflow -f");
  const linger = spawnSync("loginctl", ["show-user", process.env.USER ?? "", "-p", "Linger"], { encoding: "utf8" });
  if (linger.stdout?.trim() === "Linger=no") {
    console.log("It starts when you log in. To keep it running without a login session: loginctl enable-linger");
    console.log("(then the desktop keyring may be locked, and agents that keep their login there may fail).");
  }
}

export function uninstallService(): void {
  const path = unitPath();
  if (!existsSync(path)) return void console.log("agflow is not installed as a service.");
  spawnSync("systemctl", ["--user", "disable", "--now", UNIT], { stdio: "inherit" });
  rmSync(path);
  systemctl("daemon-reload");
  console.log(`Removed ${path}`);
}
