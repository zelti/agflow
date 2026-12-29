// agflow settings: default agent and model per role, and models the user never wants.
// Stored in configDir()/config.json; every key is optional and falls back to the defaults below.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { configDir } from "../shared/paths.ts";
import { AGENTS } from "../shared/agents.ts";
import { AGENT_KINDS, ROLES, type AgentKind, type ModelChoice, type Pool, type Role } from "../shared/types.ts";

z.config({ jitless: true });

const Choice = z.object({
  agent: z.enum(AGENT_KINDS),
  model: z.string().min(1),
  effort: z.string().optional(),
});
type ChoiceInput = z.infer<typeof Choice>;

const Config = z.object({
  roles: z.partialRecord(z.enum(ROLES), Choice).optional(),
  /** Model ids or pools that are never used, e.g. "gemini-4-carbon-medium" or "claude-code". */
  excluded: z.array(z.string()).optional(),
  /** Language of the phone notifications: "es" (default) or "en". The panel follows the phone's own setting. */
  language: z.enum(["es", "en"]).optional(),
  /** Safety brake: pause a run that makes this many tool calls, or spends this share (0..1) of its pool. */
  /**
   * Review of a worker's PR by another model before merge. auto (default true): when a worker agflow drives opens
   * its PR. rounds (default 2): reviews with fixes before the user is told. agent/model: who reviews; unset, the
   * balancer picks one from the other company than the worker.
   */
  review: z
    .object({
      auto: z.boolean().optional(),
      rounds: z.number().int().min(1).optional(),
      /** When the user looks at the PR before the merge: always, only for tickets that touch screens (default), never. */
      user: z.enum(["always", "ui", "never"]).optional(),
      agent: z.enum(AGENT_KINDS).optional(),
      model: z.string().min(1).optional(),
      effort: z.string().optional(),
    })
    .optional(),
  /** How many times a stuck worker gets a planner's help before the user is told (default 2; 0 turns it off). */
  escalations: z.number().int().min(0).optional(),
  brake: z.object({ toolCalls: z.number().int().positive().optional(), quotaShare: z.number().positive().max(1).optional() }).optional(),
  /**
   * Commands agflow allows without a permission card. worker: for a ticket's worker, one rule per line,
   * word by word: {crew} is the project's .agflow/crew, {n} the worker's own ticket, {num} any number, and a
   * last * any further words. Unset, DEFAULT_WORKER_ALLOW applies; set, it replaces it. Shell operators, a second line and
   * options that run another program (-exec, -toolexec) always ask, whatever the rules say.
   */
  allow: z.object({ worker: z.array(z.string().min(1)).optional() }).optional(),
  /**
   * hosts: names the panel answers to behind your own HTTPS reverse proxy, e.g. "agflow.example.test". Set, the
   * panel also listens on dataDir()/web/web.sock for that proxy. Read when the service starts.
   */
  web: z.object({ hosts: z.array(z.string().regex(/^[a-z0-9.-]+$/)).optional() }).optional(),
});

/** The kit steps a worker runs on its own ticket and worktree, opening its PR (never merging it) and closing the ticket after the merge (finish refuses to delete unsaved work), and Go commands that only build, test or format. */
export const DEFAULT_WORKER_ALLOW = [
  "{crew} wt test {n} *",
  "{crew} wt setup {n}",
  "{crew} wt smoke {n}",
  "{crew} wt url {n} *",
  "{crew} check {n}",
  "{crew} pr open {n} *",
  "{crew} pr checks {n} *",
  "{crew} ticket show {num}",
  "{crew} ticket done {n} *",
  "{crew} ticket finish {n}",
  "{crew} wt run {n} go version",
  "{crew} wt run {n} go build *",
  "{crew} wt run {n} go vet *",
  "{crew} wt run {n} go test *",
  "{crew} wt run {n} gofmt *",
];
export type AgflowConfig = z.infer<typeof Config>;

/** Defaults agreed with the user (notes/diseno-panel.md, section 4). */
export const DEFAULT_ROLES: Record<Role, ChoiceInput> = {
  chat: { agent: "agy", model: "gemini-4-neon-medium" },
  free: { agent: "agy", model: "gemini-4-neon-medium" },
  coordinator: { agent: "agy", model: "gemini-4-hydrogen-medium" },
  planner: { agent: "agy", model: "claude-opus-5-5-medium" },
  worker: { agent: "agy", model: "gemini-4-hydrogen-medium" },
  reviewer: { agent: "agy", model: "claude-opus-5-5-medium" },
};

/** Changes some keys of config.json and keeps the rest; `undefined` removes a key. */
export function updateConfig(change: Partial<AgflowConfig>, path = configPath()): AgflowConfig {
  const current: Record<string, unknown> = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  for (const [key, value] of Object.entries(change)) {
    if (value === undefined) delete current[key];
    else current[key] = value;
  }
  const parsed = Config.parse(current);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(current, null, 2)}\n`);
  renameSync(tmp, path);
  return parsed;
}

export function configPath(): string {
  return join(configDir(), "config.json");
}

export function loadConfig(path = configPath()): AgflowConfig {
  if (!existsSync(path)) return {};
  const parsed = Config.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success) throw new Error(`invalid ${path}: ${parsed.error.message}`);
  return parsed.data;
}

/** The pool a model spends: Claude models inside Antigravity use Antigravity's own Claude quota. */
export function poolOf(agent: AgentKind, model: string): Pool {
  return AGENTS[agent].poolOf(model);
}

/**
 * The model for a role: explicit flags win, then config.json, then the defaults.
 * Fails if the result is excluded, so an excluded model is never used by accident.
 */
export function chooseModel(
  role: Role,
  config: AgflowConfig,
  override: { agent?: AgentKind; model?: string; effort?: string } = {},
): ModelChoice {
  const base = config.roles?.[role] ?? DEFAULT_ROLES[role];
  const agent = override.agent ?? base.agent;
  // A different agent than the configured one has a different model list: do not carry the model over.
  const model = override.model ?? (agent === base.agent ? base.model : AGENTS[agent].defaultModel);
  const effort = override.effort ?? (agent === base.agent ? base.effort : undefined);
  const pool = poolOf(agent, model);
  const excluded = new Set(config.excluded ?? []);
  if (excluded.has(model) || excluded.has(pool)) {
    throw new Error(`${model} (${pool}) is excluded in ${configPath()}; pick another with --model`);
  }
  return { agent, pool, model, ...(effort ? { effort } : {}) };
}

