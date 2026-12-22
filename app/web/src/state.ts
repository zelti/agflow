import type { Sign } from "./components/SignIcon.vue";
import type { Role, SessionInfo, SessionState } from "./types.ts";
import { t } from "./i18n.ts";

/** The sign each session state wears. Colour always means a state, never decoration. */
export const SIGN_OF: Record<SessionState, Sign> = {
  "waiting-permission": "must",
  running: "safe",
  starting: "idle",
  idle: "idle",
  failed: "stop",
  closed: "off",
};

/**
 * The state in words. "idle" means a different thing per role: a conversation waits for your message, a planner
 * is done (its plan is on the ticket), a worker ended its turn.
 */
export function stateLabel(state: SessionState, role?: Role): string {
  if (state === "idle" && role === "planner") return t("state.idle.planner");
  if (state === "idle" && role === "worker") return t("state.idle.worker");
  return t(`state.${state}`);
}

/** "drhidraulica #12" or "drhidraulica". */
export function where(session: Pick<SessionInfo, "project" | "ticket">): string {
  return session.ticket ? `${session.project} #${session.ticket}` : session.project;
}

/** A short model name for people: gemini-4-hydrogen-medium → Hydrogen medium, sonnet → Sonnet. */
export { modelLabel } from "../../src/shared/agents.ts";
