// Session names and ticket numbers, as core/lib.sh had them (kit 2.4: in TypeScript).
//
// A session is one agent conversation working on one ticket. Its name is the one the user gave it
// (e.g. their terminal tab's) or, when none is given, an automatic one:
//   <agent>-<first 4 chars of the session id>-t<ticket>      e.g. claude-fd71-t12
// The agent and session id come from the environment (AF_AGENT / AF_SESSION_ID override them).

import type { KitConf } from "./conf.ts";

/** An error the kit reports as is (to stderr, exit 1), like `die` in the bash kit. */
export class KitError extends Error {}

type Env = NodeJS.ProcessEnv;

/** How each agent shows itself in the environment (agents/<name>.sh: _detect and _session_id). */
const AGENT_ENV: Record<string, { detect(env: Env): boolean; sessionId(env: Env): string }> = {
  claude: {
    detect: (env) => env.CLAUDECODE === "1" || (env.AI_AGENT ?? "").startsWith("claude"),
    sessionId: (env) => env.CLAUDE_CODE_SESSION_ID ?? "",
  },
  antigravity: {
    detect: (env) => (env.AI_AGENT ?? "").includes("antigravity") || Object.keys(env).some((k) => k.startsWith("ANTIGRAVITY")),
    sessionId: (env) => env.ANTIGRAVITY_ROOT_CONVERSATION_ID || env.ANTIGRAVITY_CONVERSATION_ID || "",
  },
};

function agents(conf: KitConf): string[] {
  return conf.get("AGENTS").split(/\s+/).filter((a) => a in AGENT_ENV);
}

export function sessionKind(conf: KitConf, env: Env = process.env): string {
  if (env.AF_AGENT) return env.AF_AGENT;
  const found = agents(conf).find((a) => AGENT_ENV[a]!.detect(env));
  if (found) return found;
  return env.AI_AGENT ? env.AI_AGENT.split(/[_-]/)[0]! : "";
}

export function sessionId(conf: KitConf, env: Env = process.env): string {
  let id = env.AF_SESSION_ID ?? "";
  if (!id) for (const a of agents(conf)) if ((id = AGENT_ENV[a]!.sessionId(env))) break;
  return id.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 4);
}

/** Automatic name for ticket <n>, or undefined if the environment doesn't tell who we are. */
export function sessionAuto(conf: KitConf, n: string, env: Env = process.env): string | undefined {
  const kind = sessionKind(conf, env);
  const id = sessionId(conf, env);
  return kind && id ? `${kind}-${id}-t${n}` : undefined;
}

/** Normalizes and validates a session name (given, or automatic for ticket <n>). */
export function checkSession(conf: KitConf, given: string | undefined, n?: string, env: Env = process.env): string {
  let session = given ?? "";
  if (!session) {
    if (n) session = sessionAuto(conf, n, env) ?? "";
    if (!session) {
      throw new KitError(
        "Can't tell which session this is: pass a session name (e.g. the name of the user's terminal tab), or set AF_AGENT and AF_SESSION_ID.",
      );
    }
  }
  session = session.toLowerCase().replaceAll(" ", "-");
  const regex = conf.get("SESSION_REGEX");
  if (!new RegExp(regex).test(session)) {
    throw new KitError(`Invalid session name '${session}': use lowercase letters, digits, '-', '.' or '_' (regex: ${regex}).`);
  }
  return session;
}

export function checkNumber(value: string | undefined): string {
  if (!value || !/^[0-9]+$/.test(value)) throw new KitError(`Missing or invalid ticket number: '${value ?? ""}'`);
  return value;
}
