// How the daemon drives each agent over ACP. One driver per agent, picked with driverFor(kind): the rest of the
// daemon never asks which agent it is. What an agent *is* (name, pools, models) is in shared/agents.ts.

import type { AgentConnection, Json, JsonObject } from "../acp.ts";
import type { AgentInfo } from "../../shared/agents.ts";
import type { ModelChoice, QuotaSnapshot } from "../../shared/types.ts";

export interface AgentDriver extends AgentInfo {
  /** The program to spawn and its arguments. Throws with a clear message when it is not installed. */
  /** The agent's command for a session started in `cwd`. */
  command(cwd?: string): { command: string; args: string[] };
  /** The ACP mode id to set right after session/new or session/load. */
  modeFor(writes: boolean): string;
  /** Selects the choice's model (and effort) in a session that was just opened. `opened` is session/new's result. */
  applyModel(connection: AgentConnection, sessionId: string, opened: Json, choice: ModelChoice): Promise<void>;
  /**
   * Whether to send session/close before restarting the process to reopen the same conversation with
   * session/load (a read-only chat that becomes free).
   */
  closeBeforeReload: boolean;
  /**
   * A read-only session of this agent relies on the project's command guard (agflow kit) to refuse changes,
   * because the agent's own settings may let it act without asking.
   */
  readOnlyNeedsGuard: boolean;
  /** Quota the agent pushes during a session (an ACP notification other than session/update). */
  quotaFromNotification?(method: string, params: JsonObject): QuotaSnapshot | undefined;
  /** Quota read on demand, polled by the daemon. */
  readQuota?(): Promise<QuotaSnapshot[]>;
  /**
   * Whether the agent's own login works, checked quickly and without opening a sign-in flow. Without it
   * a signed-out agent would wait for a browser login nobody sees. Absent: no check.
   */
  signedIn?(): Promise<boolean>;
}
