import type { Sign } from "./components/SignIcon.vue";
import type { SessionInfo, SessionState } from "./types.ts";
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

export function stateLabel(state: SessionState): string {
  return t(`state.${state}`);
}

/** "drhidraulica #12" or "drhidraulica". */
export function where(session: Pick<SessionInfo, "project" | "ticket">): string {
  return session.ticket ? `${session.project} #${session.ticket}` : session.project;
}

/** A short model name for people: gemini-4-hydrogen-medium → Hydrogen medium, sonnet → Sonnet. */
export function modelLabel(model: string): string {
  const named = /^(?:gemini-\d+-)?([a-z]+)(?:-\d+(?:-\d+)?)?(?:-(low|medium|high))?$/i.exec(model.replace(/^claude-/, ""));
  if (!named?.[1]) return model;
  const name = named[1].charAt(0).toUpperCase() + named[1].slice(1);
  return named[2] ? `${name} ${named[2]}` : name;
}
