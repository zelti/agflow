// The phone's terminal: the user's own herdr session, seen and typed into from the panel (canal 059-062).
// No PTY of our own: herdr keeps the terminals, the PC shows them, and the panel reads a pane's screen and sends
// text and keys to it through herdr's CLI. So the phone and the PC share one terminal.
//
// Access is the user's choice, made on the PC: `agflow terminal enable` turns it on and opens a 15-minute window
// to register a passkey (the phone's fingerprint or face). Only the CLI (socket, mode 0600) can do that, so the
// panel's password alone never opens a shell. Opening the terminal asks for the passkey; the grant is tied to the
// panel session and lapses after 20 idle minutes (4 hours at most). What is typed is never logged.

import { createHash, randomBytes, verify as verifySignature } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { configDir } from "../shared/paths.ts";

const PAIRING_MS = 15 * 60_000;
const CHALLENGE_MS = 2 * 60_000;
const GRANT_IDLE_MS = 20 * 60_000;
const GRANT_MAX_MS = 4 * 60 * 60_000;

// ── herdr ──────────────────────────────────────────────────────────────────

export interface HerdrPane {
  id: string;
  tab: string;
  title: string;
  cwd: string;
  agent?: string;
  status: string;
  focused: boolean;
}
export interface HerdrTab {
  id: string;
  label: string;
  number: number;
  status: string;
}
export interface HerdrWorkspace {
  id: string;
  label: string;
  status: string;
  activeTab: string;
  tabs: HerdrTab[];
  panes: HerdrPane[];
}

const PANE_ID = /^[A-Za-z0-9]+:p[0-9]+$/;
const WORKSPACE_ID = /^[A-Za-z0-9]+$/;
/** One step of typing: some text, or one key. */
export interface TypeOp {
  text?: string;
  key?: string;
}
const NAMED_KEYS = new Set(["enter", "tab", "esc", "up", "down", "left", "right", "backspace", "delete", "home", "end", "pageup", "pagedown"]);
/** Keys the panel's key bar and keyboard send; nothing else reaches send-keys. */
export const allowedKey = (key: string) => NAMED_KEYS.has(key) || /^ctrl\+[a-z]$/.test(key) || /^alt\+[a-z0-9.,;/-]$/.test(key);

/** Runs herdr; resolves its stdout. Without SSH_*, so an agy started in a new pane uses the desktop's login. */
export type HerdrRun = (args: string[]) => Promise<string>;
export const runHerdr: HerdrRun = (args) =>
  new Promise((done, fail) => {
    const env = { ...process.env };
    for (const name of ["SSH_CLIENT", "SSH_CONNECTION", "SSH_TTY"]) delete env[name];
    execFile("herdr", args, { env, encoding: "utf8", timeout: 15_000, maxBuffer: 8 * 1024 * 1024 }, (error, out, err) => {
      if (error) fail(new Error(String(err || error.message).trim().split("\n").slice(-3).join("\n")));
      else done(String(out));
    });
  });

const json = (text: string): Record<string, unknown> => {
  const data = JSON.parse(text) as { result?: Record<string, unknown> };
  return data.result ?? {};
};
const str = (v: unknown) => (typeof v === "string" ? v : "");

export class Herdr {
  constructor(private readonly run: HerdrRun = runHerdr) {}

  async workspaces(): Promise<HerdrWorkspace[]> {
    const listed = (json(await this.run(["workspace", "list"])).workspaces ?? []) as Record<string, unknown>[];
    const panes = (json(await this.run(["pane", "list"])).panes ?? []) as Record<string, unknown>[];
    const tabs = (json(await this.run(["tab", "list"])).tabs ?? []) as Record<string, unknown>[];
    return listed.map((w) => ({
      id: str(w.workspace_id),
      label: str(w.label),
      status: str(w.agent_status),
      activeTab: str(w.active_tab_id),
      tabs: tabs
        .filter((t) => t.workspace_id === w.workspace_id)
        .map((t) => ({ id: str(t.tab_id), label: str(t.label) || str(t.tab_id), number: typeof t.number === "number" ? t.number : 0, status: str(t.agent_status) || "unknown" })),
      panes: panes
        .filter((p) => p.workspace_id === w.workspace_id)
        .map((p) => ({
          id: str(p.pane_id),
          tab: str(p.tab_id),
          title: str(p.terminal_title_stripped) || str(p.terminal_title) || str(p.pane_id),
          cwd: str(p.foreground_cwd) || str(p.cwd),
          ...(str(p.agent) ? { agent: str(p.agent) } : {}),
          status: str(p.agent_status) || "unknown",
          focused: p.focused === true,
        })),
    }));
  }

  /** The pane's screen with its colours (ANSI). An agent's full-screen UI reads best as the visible screen. */
  read(pane: string, agent: boolean): Promise<string> {
    if (!PANE_ID.test(pane)) throw new Error(`bad pane id ${pane}`);
    return this.run(["pane", "read", pane, "--source", agent ? "visible" : "recent-unwrapped", "--lines", "200", "--format", "ansi"]);
  }

  /**
   * Whether a shell pane is at its prompt: the shell holds the terminal's foreground (the kernel's view, from herdr).
   * False while a program runs in it (vim, less, sudo asking, tests).
   */
  async atPrompt(pane: string): Promise<boolean> {
    if (!PANE_ID.test(pane)) throw new Error(`bad pane id ${pane}`);
    const info = (json(await this.run(["pane", "process-info", "--pane", pane])).process_info ?? {}) as Record<string, unknown>;
    return typeof info.shell_pid === "number" && info.foreground_process_group_id === info.shell_pid;
  }

  /**
   * A line of text and Enter. An agent gets it as a prompt (bracketed paste); a shell as typed text. `clear` first
   * empties the terminal's own input line (Ctrl+U), when it had text the panel's line took over.
   */
  async send(pane: string, text: string, agent: boolean, clear = false): Promise<void> {
    if (!PANE_ID.test(pane)) throw new Error(`bad pane id ${pane}`);
    if (clear) await this.run(["pane", "send-keys", pane, "ctrl+u"]);
    if (agent) {
      // Refused while the agent waits at a question or an approval: then it is typed like in a shell.
      const sent = await this.run(["agent", "prompt", pane, text]).then(() => true, () => false);
      if (sent) return;
    }
    if (text) await this.run(["pane", "send-text", pane, text]);
    await this.run(["pane", "send-keys", pane, "enter"]);
  }

  async keys(pane: string, keys: string[]): Promise<void> {
    if (!PANE_ID.test(pane)) throw new Error(`bad pane id ${pane}`);
    const bad = keys.find((k) => !allowedKey(k));
    if (bad) throw new Error(`key not allowed: ${bad}`);
    await this.run(["pane", "send-keys", pane, ...keys]);
  }

  /**
   * Typing as it happens on the phone: text and keys in order, as few herdr calls as possible (runs of text are
   * sent together, runs of keys too).
   */
  async type(pane: string, ops: TypeOp[]): Promise<void> {
    if (!PANE_ID.test(pane)) throw new Error(`bad pane id ${pane}`);
    const bad = ops.find((op) => op.key !== undefined && !allowedKey(op.key));
    if (bad) throw new Error(`key not allowed: ${bad.key}`);
    let i = 0;
    while (i < ops.length) {
      if (ops[i]!.text !== undefined) {
        let text = "";
        while (i < ops.length && ops[i]!.text !== undefined) text += ops[i++]!.text;
        if (text) await this.run(["pane", "send-text", pane, text]);
      } else {
        const keys: string[] = [];
        while (i < ops.length && ops[i]!.key !== undefined) keys.push(ops[i++]!.key!);
        await this.run(["pane", "send-keys", pane, ...keys]);
      }
    }
  }

  /** A new terminal in a workspace, without taking the PC's focus. Returns its pane id when herdr says it. */
  async newTab(workspace: string): Promise<string | undefined> {
    if (!WORKSPACE_ID.test(workspace)) throw new Error(`bad workspace id ${workspace}`);
    const out = json(await this.run(["tab", "create", "--workspace", workspace, "--no-focus"]));
    const found = JSON.stringify(out).match(/"pane_id":"([^"]+)"/);
    return found?.[1];
  }
}

// ── Access: passkeys, pairing window, grants ────────────────────────────────

interface Passkey {
  id: string;
  /** SubjectPublicKeyInfo, DER, base64url. */
  spki: string;
  rpId: string;
  signCount: number;
  label: string;
  createdAt: string;
}
interface TerminalFile {
  enabled: boolean;
  passkeys: Passkey[];
}

const b64 = (buf: Uint8Array | Buffer) => Buffer.from(buf).toString("base64url");
const unb64 = (text: string) => Buffer.from(text, "base64url");
const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest();
const sessionKeyOf = (token: string) => b64(sha256(token));

export class TerminalAccess {
  private data: TerminalFile;
  private pairingUntil = 0;
  private readonly challenges = new Map<string, { kind: "create" | "get"; session: string; until: number }>();
  private readonly grants = new Map<string, { since: number; last: number }>();

  constructor(
    private readonly path = join(configDir(), "terminal.json"),
    private readonly now: () => number = Date.now,
  ) {
    this.data = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as TerminalFile) : { enabled: false, passkeys: [] };
  }

  private save(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(tmp, this.path);
  }

  // From the CLI only.
  enable(): { pairingUntil: string } {
    this.data.enabled = true;
    this.save();
    this.pairingUntil = this.now() + PAIRING_MS;
    return { pairingUntil: new Date(this.pairingUntil).toISOString() };
  }
  disable(forget: boolean): void {
    this.data.enabled = false;
    if (forget) this.data.passkeys = [];
    this.save();
    this.grants.clear();
    this.pairingUntil = 0;
  }
  status() {
    return {
      enabled: this.data.enabled,
      pairing: this.pairingUntil > this.now(),
      passkeys: this.data.passkeys.map(({ id, label, rpId, createdAt }) => ({ id, label, rpId, createdAt })),
    };
  }

  state(session: string) {
    return { enabled: this.data.enabled, pairing: this.data.enabled && this.pairingUntil > this.now(), passkeys: this.data.passkeys.length, unlocked: this.unlocked(session) };
  }

  unlocked(session: string): boolean {
    if (!this.data.enabled) return false;
    const grant = this.grants.get(sessionKeyOf(session));
    const now = this.now();
    if (!grant || now - grant.last > GRANT_IDLE_MS || now - grant.since > GRANT_MAX_MS) {
      this.grants.delete(sessionKeyOf(session));
      return false;
    }
    grant.last = now;
    return true;
  }

  lock(session: string): void {
    this.grants.delete(sessionKeyOf(session));
  }

  private challenge(kind: "create" | "get", session: string): string {
    const now = this.now();
    for (const [key, c] of this.challenges) if (c.until < now) this.challenges.delete(key);
    const value = b64(randomBytes(32));
    this.challenges.set(value, { kind, session: sessionKeyOf(session), until: now + CHALLENGE_MS });
    return value;
  }

  /** The challenge must be ours, unused, of this kind and for this panel session. */
  private takeChallenge(value: string, kind: "create" | "get", session: string): void {
    const found = this.challenges.get(value);
    this.challenges.delete(value);
    if (!found || found.kind !== kind || found.session !== sessionKeyOf(session) || found.until < this.now()) throw new Error("the request expired; try again");
  }

  registerOptions(session: string, rpId: string) {
    if (!this.data.enabled) throw new Error("the terminal is off; on the PC run: agflow terminal enable");
    if (this.pairingUntil <= this.now()) throw new Error("registering a phone is only possible for 15 minutes after running on the PC: agflow terminal enable");
    return { challenge: this.challenge("create", session), rpId, userId: b64(randomBytes(16)), exclude: this.data.passkeys.filter((p) => p.rpId === rpId).map((p) => p.id) };
  }

  register(session: string, origin: string, body: RegisterBody): void {
    if (this.pairingUntil <= this.now()) throw new Error("the time to register a phone ran out; on the PC run: agflow terminal enable");
    const client = checkClientData(body.clientDataJSON, "webauthn.create", origin);
    this.takeChallenge(client.challenge, "create", session);
    const rpId = new URL(origin).hostname;
    const auth = checkAuthData(unb64(body.authenticatorData), rpId);
    if (body.algorithm !== -7) throw new Error("this passkey does not use ES256");
    this.data.passkeys = this.data.passkeys.filter((p) => p.id !== body.id);
    this.data.passkeys.push({ id: body.id, spki: body.publicKey, rpId, signCount: auth.signCount, label: body.label.slice(0, 60) || "teléfono", createdAt: new Date(this.now()).toISOString() });
    this.save();
    this.pairingUntil = 0;
  }

  unlockOptions(session: string, rpId: string) {
    if (!this.data.enabled) throw new Error("the terminal is off; on the PC run: agflow terminal enable");
    const ids = this.data.passkeys.filter((p) => p.rpId === rpId).map((p) => p.id);
    if (!ids.length) throw new Error("no phone registered for this address yet: on the PC run agflow terminal enable, then register it in Settings");
    return { challenge: this.challenge("get", session), rpId, allow: ids };
  }

  unlock(session: string, origin: string, body: UnlockBody): void {
    const passkey = this.data.passkeys.find((p) => p.id === body.id);
    if (!passkey) throw new Error("unknown passkey");
    const client = checkClientData(body.clientDataJSON, "webauthn.get", origin);
    this.takeChallenge(client.challenge, "get", session);
    if (new URL(origin).hostname !== passkey.rpId) throw new Error("this passkey belongs to another address");
    const authData = unb64(body.authenticatorData);
    const auth = checkAuthData(authData, passkey.rpId);
    const signed = Buffer.concat([authData, sha256(unb64(body.clientDataJSON))]);
    const ok = verifySignature("sha256", signed, { key: unb64(passkey.spki), format: "der", type: "spki" }, unb64(body.signature));
    if (!ok) throw new Error("the passkey's signature does not match");
    // Synced passkeys (Google, iCloud) always say 0; a counter that goes back means a cloned key.
    if ((passkey.signCount > 0 || auth.signCount > 0) && auth.signCount <= passkey.signCount) throw new Error("the passkey's counter went back; register it again");
    passkey.signCount = auth.signCount;
    this.save();
    const now = this.now();
    this.grants.set(sessionKeyOf(session), { since: now, last: now });
  }
}

/** clientDataJSON: its type, and the exact origin the browser saw (with its port). */
function checkClientData(encoded: string, type: string, origin: string): { challenge: string } {
  const client = JSON.parse(unb64(encoded).toString("utf8")) as { type?: string; challenge?: string; origin?: string };
  if (client.type !== type) throw new Error("unexpected passkey response");
  if (client.origin !== origin) throw new Error("the passkey answered for another address");
  if (!client.challenge) throw new Error("the passkey response has no challenge");
  return { challenge: client.challenge };
}

/** authenticatorData: the site's hash, user present and verified (fingerprint or PIN), the signature counter. */
function checkAuthData(data: Buffer, rpId: string): { signCount: number } {
  if (data.length < 37) throw new Error("short passkey data");
  if (!data.subarray(0, 32).equals(sha256(rpId))) throw new Error("the passkey is for another site");
  const flags = data[32]!;
  if (!(flags & 0x01) || !(flags & 0x04)) throw new Error("the passkey did not check it was you (fingerprint, face or PIN)");
  return { signCount: data.readUInt32BE(33) };
}

const RegisterBody = z.object({
  id: z.string().min(1).max(1024),
  publicKey: z.string().min(1).max(4096),
  algorithm: z.number(),
  authenticatorData: z.string().min(1).max(8192),
  clientDataJSON: z.string().min(1).max(8192),
  label: z.string().max(200).default(""),
});
type RegisterBody = z.infer<typeof RegisterBody>;
const UnlockBody = z.object({
  id: z.string().min(1).max(1024),
  authenticatorData: z.string().min(1).max(8192),
  clientDataJSON: z.string().min(1).max(8192),
  signature: z.string().min(1).max(1024),
});
type UnlockBody = z.infer<typeof UnlockBody>;

// ── Web routes (/api/terminal), behind the panel's login and CSRF ───────────

/**
 * `session` gives the panel session's cookie token, which the grant is tied to. The origin comes from the Origin
 * header (sent on every POST), checked against what the passkey says the browser saw.
 */
/**
 * The fish history, for the phone's suggestions. Read on the PC; only the few lines that match what is being typed
 * go to the phone, and never a line that looks like it carries a secret.
 */
const SECRET = [
  /(?:TOKEN|SECRET|PASS(?:WORD|WD)?|API_?KEY|PRIVATE_?KEY|AUTH|COOKIE|BEARER|CREDENTIAL)[A-Z_]*=/i,
  /(?:--password|--passwd|--token|--secret|--api-key|-p\s*\S{6,}|authorization:)/i,
  /https?:\/\/[^/\s:@]+:[^@\s]+@/,
  /(?:ghp_|gho_|ghs_|github_pat_|sk-ant-|sk-[A-Za-z0-9]{16}|AIza|ya29\.|xox[baprs]-|glpat-|AKIA[0-9A-Z]{12})/,
];
export class ShellHistory {
  private cache?: { mtime: number; lines: string[] };
  constructor(private readonly file = join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "fish", "fish_history")) {}

  /** Most recent first, each command once, without long lines and lines with secrets. */
  lines(): string[] {
    let mtime: number;
    try {
      mtime = statSync(this.file).mtimeMs;
    } catch {
      return [];
    }
    if (this.cache?.mtime === mtime) return this.cache.lines;
    const all: string[] = [];
    for (const row of readFileSync(this.file, "utf8").split("\n")) {
      if (!row.startsWith("- cmd: ")) continue;
      // fish escapes \\ and \n in its history file.
      all.push(row.slice(7).replace(/\\(.)/g, (_m, c: string) => (c === "n" ? "\n" : c)));
    }
    const seen = new Set<string>();
    const lines: string[] = [];
    for (let i = all.length - 1; i >= 0; i--) {
      const cmd = all[i]!.trim();
      if (!cmd || cmd.length > 200 || cmd.includes("\n") || seen.has(cmd) || SECRET.some((re) => re.test(cmd))) continue;
      seen.add(cmd);
      lines.push(cmd);
    }
    this.cache = { mtime, lines };
    return lines;
  }

  /** Lines that start with `q` first, then lines that contain it; the most recent first within each. */
  find(q: string, limit: number): string[] {
    const lines = this.lines();
    const query = q.trim();
    if (!query) return lines.slice(0, limit);
    const starts = lines.filter((l) => l.startsWith(query) && l !== query);
    const has = lines.filter((l) => !l.startsWith(query) && l.includes(query));
    return [...starts, ...has].slice(0, limit);
  }
}

export function terminalRoutes(access: TerminalAccess, herdr: Herdr, session: (c: Context) => string, history = new ShellHistory()): Hono {
  const app = new Hono();
  const originOf = (c: Context) => {
    const origin = c.req.header("origin");
    if (!origin) throw new Error("missing Origin");
    return origin;
  };
  const rpIdOf = (c: Context) => new URL(originOf(c)).hostname;
  /** Last screen sent per pane and panel session, to answer "unchanged" instead of the same text again. */
  const lastScreen = new Map<string, string>();

  app.get("/state", (c) => c.json(access.state(session(c))));
  app.post("/passkey/options", (c) => c.json(access.registerOptions(session(c), rpIdOf(c))));
  app.post("/passkey", async (c) => {
    access.register(session(c), originOf(c), RegisterBody.parse(await c.req.json()));
    return c.json({ ok: true });
  });
  app.post("/unlock/options", (c) => c.json(access.unlockOptions(session(c), rpIdOf(c))));
  app.post("/unlock", async (c) => {
    access.unlock(session(c), originOf(c), UnlockBody.parse(await c.req.json()));
    console.log("agflow: terminal unlocked with a passkey");
    return c.json({ ok: true });
  });
  app.post("/lock", (c) => {
    access.lock(session(c));
    return c.json({ ok: true });
  });

  // Everything below needs the passkey's grant.
  app.use("/w/*", async (c, next) => {
    if (!access.unlocked(session(c))) return c.json({ error: "locked" }, 423);
    await next();
  });
  app.get("/w/workspaces", async (c) => c.json(await herdr.workspaces()));
  app.get("/w/panes/:id", async (c) => {
    const pane = c.req.param("id");
    const agent = c.req.query("agent") === "1";
    // A shell's prompt decides whether the phone types into its own line or straight into the terminal.
    const [screen, prompt] = await Promise.all([herdr.read(pane, agent), agent ? Promise.resolve(false) : herdr.atPrompt(pane).catch(() => false)]);
    const key = `${sessionKeyOf(session(c))}#${pane}`;
    const hash = b64(sha256(screen)).slice(0, 16);
    if (c.req.query("since") === hash && lastScreen.get(key) === hash) return c.json({ hash, prompt, unchanged: true });
    lastScreen.set(key, hash);
    return c.json({ hash, prompt, screen });
  });
  // A POST, so what is being typed stays out of URLs.
  app.post("/w/history", async (c) => {
    const { q, limit } = z.object({ q: z.string().max(200).default(""), limit: z.number().int().min(1).max(50).default(8) }).parse(await c.req.json());
    return c.json({ commands: history.find(q, limit) });
  });
  app.post("/w/panes/:id/send", async (c) => {
    const { text, agent, clear } = z
      .object({ text: z.string().max(16_384), agent: z.boolean().default(false), clear: z.boolean().default(false) })
      .parse(await c.req.json());
    await herdr.send(c.req.param("id"), text, agent, clear);
    console.log(`agflow: terminal input sent to pane ${c.req.param("id")}`);
    return c.json({ ok: true });
  });
  app.post("/w/panes/:id/keys", async (c) => {
    const { keys } = z.object({ keys: z.array(z.string()).min(1).max(8) }).parse(await c.req.json());
    await herdr.keys(c.req.param("id"), keys);
    return c.json({ ok: true });
  });
  app.post("/w/panes/:id/type", async (c) => {
    const { ops } = z
      .object({ ops: z.array(z.union([z.object({ text: z.string().max(4096) }), z.object({ key: z.string().max(16) })])).min(1).max(200) })
      .parse(await c.req.json());
    await herdr.type(c.req.param("id"), ops);
    return c.json({ ok: true });
  });
  app.post("/w/workspaces/:id/tab", async (c) => c.json({ pane: (await herdr.newTab(c.req.param("id"))) ?? null }));
  return app;
}
