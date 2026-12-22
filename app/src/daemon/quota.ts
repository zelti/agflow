import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { z } from "zod";
import type { QuotaReader } from "../shared/contracts";
import type { Pool, QuotaSnapshot } from "../shared/types";

z.config({ jitless: true });

const execFileAsync = promisify(execFile);

const DEFAULT_TIMEOUT_MS = 15_000;

const AgyBucketSchema = z.object({
  id: z.string(),
  window: z.string(),
  remaining_fraction: z.number(),
  reset_time: z.string().optional(),
});

const AgyGroupSchema = z.object({
  name: z.string(),
  buckets: z.array(AgyBucketSchema),
});

const AgyUsageOutputSchema = z.object({
  status: z.string().optional(),
  command: z.object({
    name: z.literal("usage"),
    data: z.object({
      groups: z.array(AgyGroupSchema),
    }),
  }),
});

const ClaudeMeterSchema = z.object({
  meterId: z.string(),
  usedPercent: z.number().optional(),
  resetsAt: z.string().optional(),
  status: z.string().optional(),
});

const ClaudePoolSchema = z.object({
  poolId: z.string(),
  meters: z.array(ClaudeMeterSchema),
});

const ClaudeQuotaUpdateSchema = z.object({
  pools: z.array(ClaudePoolSchema),
});

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function resolveAgyPool(groupName: string, bucketIds: readonly string[]): Pool | undefined {
  if (bucketIds.some((id) => id.startsWith("gemini-")) || /gemini/i.test(groupName)) {
    return "agy:gemini";
  }
  if (bucketIds.some((id) => id.startsWith("3p-")) || /claude/i.test(groupName)) {
    return "agy:claude";
  }
  return undefined;
}

export interface AgyQuotaReaderOptions {
  /** Override command execution for tests; must return the raw stdout of `agy usage --json`. */
  run?: () => Promise<string>;
  /** Command timeout in milliseconds (default: 15000). */
  timeoutMs?: number;
  /** Override current clock for deterministic tests. */
  now?: () => Date;
}

export class AgyQuotaReader implements QuotaReader {
  private readonly run: () => Promise<string>;
  private readonly now: () => Date;

  constructor(options: AgyQuotaReaderOptions = {}) {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.now = options.now ?? (() => new Date());
    this.run =
      options.run ??
      (async () => {
        try {
          const { stdout } = await execFileAsync("agy", ["usage", "--json"], {
            encoding: "utf8",
            timeout: timeoutMs,
            maxBuffer: 2 * 1024 * 1024,
          });
          return stdout;
        } catch (err) {
          const detail =
            err instanceof Error && "stderr" in err && typeof err.stderr === "string" && err.stderr.trim()
              ? err.stderr.trim()
              : err instanceof Error
                ? err.message
                : String(err);
          throw new Error(`Failed to run "agy usage --json": ${detail}`);
        }
      });
  }

  async readAgy(): Promise<QuotaSnapshot[]> {
    const stdout = await this.run();
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(stdout);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid JSON from "agy usage --json": ${msg}`);
    }

    const parsed = AgyUsageOutputSchema.parse(parsedJson);
    if (parsed.status && parsed.status !== "SUCCESS") {
      throw new Error(`"agy usage --json" returned status "${parsed.status}"`);
    }

    const readAt = this.now().toISOString();
    const snapshots: QuotaSnapshot[] = [];

    for (const group of parsed.command.data.groups) {
      const pool = resolveAgyPool(
        group.name,
        group.buckets.map((b) => b.id),
      );
      if (!pool) continue;

      const fiveHour = group.buckets.find((b) => b.window === "5h" || b.id.endsWith("-5h"));
      const weekly = group.buckets.find((b) => b.window === "weekly" || b.id.endsWith("-weekly"));
      if (!fiveHour || !weekly) continue;

      const snapshot: QuotaSnapshot = {
        pool,
        fiveHourRemaining: clamp01(fiveHour.remaining_fraction),
        weeklyRemaining: clamp01(weekly.remaining_fraction),
        ...(fiveHour.reset_time ? { fiveHourResetsAt: fiveHour.reset_time } : {}),
        ...(weekly.reset_time ? { weeklyResetsAt: weekly.reset_time } : {}),
        readAt,
        source: "agy-usage",
      };
      snapshots.push(snapshot);
    }

    return snapshots;
  }
}

function meterRemaining(meter: z.infer<typeof ClaudeMeterSchema> | undefined): number | undefined {
  if (!meter) return undefined;
  if (typeof meter.usedPercent === "number" && Number.isFinite(meter.usedPercent)) {
    return clamp01(1 - meter.usedPercent / 100);
  }
  if (meter.status === "exceeded") {
    return 0;
  }
  return undefined;
}

/**
 * Converts a `quota/status_update` notification payload from `@agentclientprotocol/claude-agent-acp`
 * (0.118.1) into a normalized `QuotaSnapshot` for the `claude-code` pool.
 * Returns `undefined` if the payload is invalid or lacks either the 5-hour or 7-day meter values.
 */
export function fromClaudeQuotaUpdate(
  params: unknown,
  now: () => Date = () => new Date(),
): QuotaSnapshot | undefined {
  const parsed = ClaudeQuotaUpdateSchema.safeParse(params);
  if (!parsed.success) return undefined;

  const planPool = parsed.data.pools.find((p) => p.poolId === "plan");
  if (!planPool) return undefined;

  const fiveHour = planPool.meters.find((m) => m.meterId === "five_hour");
  const weekly =
    planPool.meters.find((m) => m.meterId === "seven_day") ??
    planPool.meters.find((m) => m.meterId === "seven_day_overage_included");

  const fiveHourRemaining = meterRemaining(fiveHour);
  const weeklyRemaining = meterRemaining(weekly);
  if (fiveHourRemaining === undefined || weeklyRemaining === undefined) {
    return undefined;
  }

  return {
    pool: "claude-code",
    fiveHourRemaining,
    weeklyRemaining,
    ...(fiveHour?.resetsAt ? { fiveHourResetsAt: fiveHour.resetsAt } : {}),
    ...(weekly?.resetsAt ? { weeklyResetsAt: weekly.resetsAt } : {}),
    readAt: now().toISOString(),
    source: "claude-acp",
  };
}

// ---------------------------------------------------------------------------------------------
// Claude Code's own /usage command, run without its screen: `claude -p /usage`. It makes no model
// call (0 turns, 0 tokens) and reports the subscription's windows, whatever used them (terminal,
// web, phone). The text is read line by line; a format it doesn't recognize gives no reading
// rather than a wrong one.
//
//   Current session: 33% used · 2h 7m of 5h · resets Dec 22, 10:40am (America/Santiago)
//   Current week (all models): 37% used · day 4 of 7 · resets Dec 25, 5pm (America/Santiago)

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Minutes east of UTC of a time zone at a given instant, e.g. -180 for America/Santiago in summer. */
function zoneOffsetMinutes(timeZone: string, at: Date): number {
  const name = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
    .formatToParts(at)
    .find((p) => p.type === "timeZoneName")?.value;
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(name ?? "");
  if (!m) return 0;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}

/**
 * "Dec 22, 10:40am (America/Santiago)" or "10:40am (America/Santiago)" → ISO time. The year is
 * not printed: the next such time after a day ago. Undefined when it can't be read.
 */
export function parseUsageReset(text: string, now: Date): string | undefined {
  const m = /^(?:([A-Za-z]{3})\w*\s+(\d{1,2}),?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*(?:\(([^)]+)\))?$/i.exec(text.trim());
  if (!m) return undefined;
  const [, mon, day, h, min, ampm, zone] = m;
  let hour = Number(h) % 12;
  if (ampm!.toLowerCase() === "pm") hour += 12;
  const timeZone = zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    zoneOffsetMinutes(timeZone, now);
  } catch {
    return undefined;
  }
  const local = (y: number, mo: number, d: number) => {
    const guess = Date.UTC(y, mo, d, hour, Number(min ?? 0));
    // The zone's offset at that moment (twice, for a change of offset in between).
    let t = guess - zoneOffsetMinutes(timeZone, new Date(guess)) * 60_000;
    t = guess - zoneOffsetMinutes(timeZone, new Date(t)) * 60_000;
    return t;
  };
  const today = new Date(now.getTime() + zoneOffsetMinutes(timeZone, now) * 60_000);
  let t: number;
  if (mon) {
    const mo = MONTHS.indexOf(mon.toLowerCase());
    if (mo < 0) return undefined;
    t = local(today.getUTCFullYear(), mo, Number(day));
    if (t < now.getTime() - 86_400_000) t = local(today.getUTCFullYear() + 1, mo, Number(day));
  } else {
    t = local(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    if (t < now.getTime()) t += 86_400_000;
  }
  return new Date(t).toISOString();
}

/** The text `claude -p /usage` prints → the claude-code pool's snapshot, or undefined. */
export function parseClaudeUsage(text: string, now: Date = new Date()): QuotaSnapshot | undefined {
  const line = (label: RegExp) => {
    const found = text.split("\n").find((l) => label.test(l));
    if (!found) return undefined;
    const used = /(\d+(?:\.\d+)?)\s*%\s*used/i.exec(found);
    if (!used) return undefined;
    const reset = /resets\s+(.+)$/i.exec(found);
    return { left: clamp01((100 - Number(used[1])) / 100), resetsAt: reset ? parseUsageReset(reset[1]!, now) : undefined };
  };
  const session = line(/^\s*current session\b/i);
  const week = line(/^\s*current week\b(?!.*\bsonnet\b|.*\bopus\b)/i) ?? line(/^\s*current week\b/i);
  if (!session || !week) return undefined;
  return {
    pool: "claude-code",
    fiveHourRemaining: session.left,
    weeklyRemaining: week.left,
    ...(session.resetsAt ? { fiveHourResetsAt: session.resetsAt } : {}),
    ...(week.resetsAt ? { weeklyResetsAt: week.resetsAt } : {}),
    readAt: now.toISOString(),
    source: "claude-usage",
  };
}

export interface ClaudeUsageReaderOptions {
  /** Override for tests: returns what `claude -p /usage` printed (its "result" text). */
  run?: () => Promise<string>;
  timeoutMs?: number;
  now?: () => Date;
}

/** Reads the claude-code pool with `claude -p /usage`; no reading when Claude Code isn't installed. */
export class ClaudeUsageReader {
  private readonly run: () => Promise<string | undefined>;
  private readonly now: () => Date;

  constructor(options: ClaudeUsageReaderOptions = {}) {
    this.now = options.now ?? (() => new Date());
    const timeoutMs = options.timeoutMs ?? 60_000;
    this.run =
      options.run ??
      (async () => {
        const claude = Bun.which("claude") ?? Bun.which("claude", { PATH: `${process.env.HOME}/.local/bin` });
        if (!claude) return undefined;
        // Not inside a Claude Code session's environment, and nothing saved to disk.
        const env = { ...process.env };
        delete env.CLAUDECODE;
        delete env.CLAUDE_CODE_ENTRYPOINT;
        const { stdout } = await execFileAsync(
          claude,
          ["-p", "/usage", "--output-format", "json", "--no-session-persistence"],
          { encoding: "utf8", timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, cwd: tmpdir(), env },
        );
        const result = (JSON.parse(stdout) as { result?: unknown }).result;
        if (typeof result !== "string") throw new Error('"claude -p /usage" returned no text');
        return result;
      });
  }

  async read(): Promise<QuotaSnapshot[]> {
    const text = await this.run();
    if (text === undefined) return [];
    const snapshot = parseClaudeUsage(text, this.now());
    if (!snapshot) throw new Error(`could not read "claude -p /usage" (its format may have changed): ${text.slice(0, 200)}`);
    return [snapshot];
  }
}
