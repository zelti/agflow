import { execFile } from "node:child_process";
import { promisify } from "node:util";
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
