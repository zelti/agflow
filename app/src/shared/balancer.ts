// The quota balancer: which agent and model should plan or build a ticket, from the ticket's estimate and the quota
// left in each pool. Pure (no Node or Bun imports): the daemon computes suggestions, the panel only shows them.
// Design: notes/diseno-panel.md section 4. Built as small rules that each narrow or order the candidates and say why.

import { AGENTS, modelLabel } from "./agents.ts";
import { AGENT_KINDS, POOLS, type AgentKind, type ModelChoice, type Pool, type QuotaSnapshot } from "./types.ts";

export const SIZES = ["S", "M", "L", "XL"] as const;
export type Size = (typeof SIZES)[number];
export const RISKS = ["low", "medium", "high"] as const;
export type Risk = (typeof RISKS)[number];

/** A model picked by hand on the ticket; it wins over the balancer. */
export interface ManualPick {
  agent: AgentKind;
  model: string;
  effort?: string;
}

/** The planner's estimate, from the ticket's "## Estimate" (or "## Estimación") YAML block. */
export interface Estimate {
  size: Size;
  risk: Risk;
  areas: string[];
  files?: number;
  sensitive: boolean;
  /** Manual choices per role. */
  plan?: ManualPick;
  work?: ManualPick;
}

/** fast, normal, high, max. */
export type Level = 0 | 1 | 2 | 3;
export const LEVEL_NAMES = ["fast", "normal", "high", "max"] as const;

export type BalancedRole = "planner" | "worker";

/** How a pool stands: ok (> 30%), low (15–30%: avoided when there is another), reserve (< 15%: never suggested). */
export type Band = "ok" | "low" | "reserve" | "unknown";

export interface PoolStanding {
  pool: Pool;
  /** min(5-hour, weekly) left, 0..1; undefined without a reading. */
  available?: number;
  band: Band;
}

export interface Suggestion {
  role: BalancedRole;
  /** Undefined when the ticket has no estimate yet. */
  size?: Size;
  level: Level;
  choice: ModelChoice;
  /** Picked by hand on the ticket. */
  manual: boolean;
  /** Why, one short line each (English; the coordinator retells it in the project's language). */
  reasons: string[];
  /** The pools at the time of the suggestion. */
  pools: PoolStanding[];
  /** One line for the panel and the CLI, e.g. "M → Antigravity · Neon medium (agy:gemini 75% · agy:claude 100% · claude-code 85%)". */
  line: string;
}

export interface BalanceInput {
  role: BalancedRole;
  estimate?: Estimate;
  quota: QuotaSnapshot[];
  /** Model ids or pools never to use (config.json "excluded"). */
  excluded?: readonly string[];
  /** At least this level, whatever the estimate (e.g. a planner called in because a worker got stuck). */
  minLevel?: Level;
  /** A planner already wrote the ticket's plan: the builder only follows it, so it can be one level cheaper. */
  hasPlan?: boolean;
  /** Per pool, the quota left (0–1) under which it is kept in reserve, in place of the 15% band (an autopilot run's stop line). */
  reserve?: Partial<Record<Pool, number>>;
  now?: Date;
}

// --- reading the estimate ----------------------------------------------------------------------

/** Areas that make a ticket at least "high", whatever its size. */
const SENSITIVE_AREAS = /^(db|database|migrations?|auth|authentication|login|payments?|billing|money|security|infra|infrastructure|hooks|ci|deploy)$/i;

/**
 * Finds the last "## Estimate" / "## Estimación" section in a ticket or plan text and reads its YAML block.
 * Only the flat keys of the format are read (size, risk, areas, files, sensitive, plan, work); unknown keys are
 * ignored. Returns undefined when there is no block or no valid size.
 */
export function parseEstimate(text: string): Estimate | undefined {
  const headings = [...text.matchAll(/^#{2,3}\s*(?:estimate|estimaci[oó]n)\s*$/gim)];
  const last = headings.at(-1);
  if (last?.index === undefined) return undefined;
  const after = text.slice(last.index + last[0].length);
  const block = /```(?:ya?ml)?\s*\n([\s\S]*?)```/i.exec(after);
  if (!block?.[1]) return undefined;
  const values = new Map<string, string>();
  for (const raw of block[1].split("\n")) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([a-z_]+)\s*:\s*(.*)$/i.exec(line);
    if (match?.[1]) values.set(match[1].toLowerCase(), (match[2] ?? "").trim().replace(/^["']|["']$/g, ""));
  }
  const size = values.get("size")?.toUpperCase();
  if (!SIZES.includes(size as Size)) return undefined;
  const risk = values.get("risk")?.toLowerCase();
  const files = Number(values.get("files"));
  const areas = (values.get("areas") ?? "")
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map((a) => a.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
  const plan = parsePick(values.get("plan"));
  const work = parsePick(values.get("work"));
  return {
    size: size as Size,
    risk: RISKS.includes(risk as Risk) ? (risk as Risk) : "medium",
    areas,
    ...(Number.isFinite(files) && files > 0 ? { files } : {}),
    sensitive: /^(true|yes|s[ií])$/i.test(values.get("sensitive") ?? ""),
    ...(plan ? { plan } : {}),
    ...(work ? { work } : {}),
  };
}

/** The text of the last estimate section, heading and YAML block, to carry it over to a plan that lost it. */
export function estimateBlock(text: string): string | undefined {
  return [...text.matchAll(/^#{2,3}\s*(?:estimate|estimaci[oó]n)\s*$\s*```(?:ya?ml)?\s*\n[\s\S]*?```/gim)].at(-1)?.[0];
}

/** "agy:claude/claude-opus-5-5-medium", "claude-code/sonnet:high" or "claude/opus": agent (or pool) / model[:effort]. */
export function parsePick(value: string | undefined): ManualPick | undefined {
  const match = /^([a-z:-]+)\/([\w.-]+)(?::(\w+))?$/i.exec(value?.trim() ?? "");
  if (!match?.[1] || !match[2]) return undefined;
  const where = match[1].toLowerCase();
  const agent = AGENT_KINDS.find((kind) => where === kind || AGENTS[kind].pools.includes(where as Pool));
  if (!agent) return undefined;
  return { agent, model: match[2], ...(match[3] ? { effort: match[3] } : {}) };
}

/** The estimate block the planner writes (and the format parseEstimate reads). */
export const ESTIMATE_FORMAT = [
  "## Estimate",
  "",
  "```yaml",
  "size: M            # S | M | L | XL",
  "risk: medium       # low | medium | high",
  "areas: [backend, db]",
  "files: 4",
  "sensitive: false",
  "```",
].join("\n");

// --- levels and tables -------------------------------------------------------------------------

/** The level a ticket needs, and why. Rules can only raise it. */
export function levelOf(estimate: Estimate): { level: Level; reasons: string[] } {
  let level = SIZES.indexOf(estimate.size) as Level;
  const reasons = [`size ${estimate.size}`];
  const raise = (to: Level, why: string) => {
    if (to > level) {
      level = to;
      reasons.push(why);
    }
  };
  if (estimate.risk === "high") raise(3, "high risk");
  const touchy = estimate.areas.filter((a) => SENSITIVE_AREAS.test(a));
  if (touchy.length) raise(2, `touches ${touchy.join(", ")}`);
  if (estimate.sensitive) raise(2, "marked sensitive");
  if ((estimate.files ?? 0) > 8) raise(2, `${estimate.files} files`);
  return { level, reasons };
}

type Candidate = Omit<ModelChoice, "pool">;
const agy = (model: string): Candidate => ({ agent: "agy", model });
const claude = (model: string, effort?: string): Candidate => ({ agent: "claude", model, ...(effort ? { effort } : {}) });

/**
 * Who builds, per level: one model per pool. Editable. Antigravity's big tickets go to its Orchestrator (a big model
 * plans read-only, Hydrogen builds, in one conversation); small ones stay on Hydrogen, which is cheaper for them.
 */
export const WORK_TABLE: Record<Level, Record<Pool, Candidate>> = {
  0: { "agy:gemini": agy("gemini-4-hydrogen-medium"), "agy:claude": agy("claude-sonnet-5-5-low"), "claude-code": claude("haiku") },
  1: { "agy:gemini": agy("gemini-4-hydrogen-high"), "agy:claude": agy("claude-sonnet-5-5-medium"), "claude-code": claude("sonnet") },
  2: { "agy:gemini": agy("gemini-pro-orchestrator-neon"), "agy:claude": agy("claude-sonnet-5-5-high"), "claude-code": claude("sonnet", "high") },
  3: { "agy:gemini": agy("gemini-pro-orchestrator"), "agy:claude": agy("claude-opus-5-5-medium"), "claude-code": claude("opus") },
};

/** Who plans: one level above the builder, capped at "high"; planning badly costs more than planning well. */
export const PLAN_TABLE: Record<0 | 1 | 2, Record<Pool, Candidate>> = {
  0: { "agy:gemini": agy("gemini-4-neon-medium"), "agy:claude": agy("claude-sonnet-5-5-medium"), "claude-code": claude("sonnet") },
  1: { "agy:gemini": agy("gemini-4-neon-medium"), "agy:claude": agy("claude-opus-5-5-medium"), "claude-code": claude("sonnet", "high") },
  2: { "agy:gemini": agy("gemini-4-neon-high"), "agy:claude": agy("claude-opus-5-5-high"), "claude-code": claude("opus") },
};

// --- quota -------------------------------------------------------------------------------------

/** Whose models each pool runs: a second opinion should come from the other company. */
export const POOL_VENDOR: Record<Pool, "google" | "anthropic"> = {
  "agy:gemini": "google",
  "agy:claude": "anthropic",
  "claude-code": "anthropic",
};

/** The pools whose models come from the same company as `pool`'s. */
export function sameVendorPools(pool: Pool): Pool[] {
  return POOLS.filter((p) => POOL_VENDOR[p] === POOL_VENDOR[pool]);
}

/** A 5-hour window that resets this soon counts as full: waiting is cheap. */
const SOON_MS = 45 * 60 * 1000;

export function standing(pool: Pool, quota: QuotaSnapshot[], now = new Date()): PoolStanding {
  const snapshot = quota.find((q) => q.pool === pool);
  if (!snapshot) return { pool, band: "unknown" };
  const resetsSoon =
    snapshot.fiveHourResetsAt !== undefined && new Date(snapshot.fiveHourResetsAt).getTime() - now.getTime() < SOON_MS;
  const available = resetsSoon ? snapshot.weeklyRemaining : Math.min(snapshot.fiveHourRemaining, snapshot.weeklyRemaining);
  const band: Band = available > 0.3 ? "ok" : available >= 0.15 ? "low" : "reserve";
  return { pool, available, band };
}

const BAND_RANK: Record<Band, number> = { ok: 3, unknown: 2, low: 1, reserve: 0 };

// --- the suggestion ----------------------------------------------------------------------------

export function suggest(input: BalanceInput): Suggestion | undefined {
  const { role, estimate } = input;
  const now = input.now ?? new Date();
  const pools = POOLS.map((pool) => standing(pool, input.quota, now));
  const excluded = new Set(input.excluded ?? []);

  const manual = role === "planner" ? estimate?.plan : estimate?.work;
  const sized = estimate ? levelOf(estimate) : undefined;
  const sizedLevel = sized?.level ?? 1;
  // Rule: with a plan, the hard part (deciding what to do) is done, so a cheaper model builds it; not for high-risk
  // or sensitive tickets, where a subtle mistake costs more than the quota saved.
  const cheaper = role === "worker" && !!input.hasPlan && !!estimate && sizedLevel > 0 && estimate.risk !== "high" && !estimate.sensitive;
  const built = (cheaper ? sizedLevel - 1 : sizedLevel) as Level;
  const workLevel = Math.max(built, input.minLevel ?? 0) as Level;
  const level: Level = role === "worker" ? workLevel : (Math.min(workLevel, 2) as Level);
  const reasons = sized ? [...sized.reasons] : ["no estimate yet: normal level"];
  if (cheaper) reasons.push("planned: one level lower to build");
  if (input.minLevel !== undefined && input.minLevel > built) reasons.push(`at least ${LEVEL_NAMES[input.minLevel]}`);

  if (manual) {
    const choice: ModelChoice = { ...manual, pool: AGENTS[manual.agent].poolOf(manual.model) };
    return finish({ role, estimate, level, choice, manual: true, reasons: ["picked on the ticket"], pools });
  }

  const table: Record<Pool, Candidate> = role === "worker" ? WORK_TABLE[level] : PLAN_TABLE[level as 0 | 1 | 2];
  let candidates = POOLS.map((pool) => ({ ...table[pool], pool, standing: pools.find((p) => p.pool === pool)! }));

  // Rule: never what the user excluded.
  candidates = candidates.filter((c) => !excluded.has(c.model) && !excluded.has(c.pool));
  // Rule: a pool under 15% (or under the reserve given for it) is a reserve: only by hand.
  const inReserve = (c: (typeof candidates)[number]) => {
    const line = input.reserve?.[c.pool];
    return line === undefined ? c.standing.band === "reserve" : c.standing.available !== undefined && c.standing.available < line;
  };
  const reserved = candidates.filter(inReserve).map((c) => c.pool);
  candidates = candidates.filter((c) => !inReserve(c));
  if (reserved.length) reasons.push(`${reserved.join(", ")} kept in reserve`);
  if (!candidates.length) return undefined;

  // Rule: Claude Code (a small Pro pool) is for small tickets, or when Antigravity's Claude is not doing well.
  const agyClaudeOk = pools.find((p) => p.pool === "agy:claude")?.band === "ok";
  const spareClaudeCode = level >= 2 && agyClaudeOk;

  candidates.sort(
    (a, b) =>
      BAND_RANK[b.standing.band] - BAND_RANK[a.standing.band] ||
      Number(spareClaudeCode && a.pool === "claude-code") - Number(spareClaudeCode && b.pool === "claude-code") ||
      (b.standing.available ?? 0) - (a.standing.available ?? 0),
  );
  const best = candidates[0]!;
  if (best.standing.band === "low") reasons.push(`every pool is low; ${best.pool} has the most left`);
  else reasons.push(`${best.pool} has the most quota left${spareClaudeCode ? " (Claude Code spared for small tickets)" : ""}`);
  const { standing: _, ...choice } = best;
  return finish({ role, estimate, level, choice, manual: false, reasons, pools });
}

function finish(s: Omit<Suggestion, "line" | "size"> & { estimate?: Estimate }): Suggestion {
  const { estimate, ...rest } = s;
  const agent = AGENTS[s.choice.agent];
  const model = modelLabel(s.choice.model);
  const effort = s.choice.effort ? ` (${s.choice.effort})` : "";
  const left = s.pools.map((p) => `${p.pool} ${p.available === undefined ? "?" : `${Math.round(p.available * 100)}%`}`).join(" · ");
  const head = estimate ? `${estimate.size} → ` : "";
  return {
    ...rest,
    ...(estimate ? { size: estimate.size } : {}),
    line: `${head}${agent.label} · ${model}${effort} (${left})`,
  };
}
