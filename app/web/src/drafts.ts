import { effectScope, reactive, watch } from "vue";
import { ImageDraft } from "./images.ts";

/** A message being written: it stays when the user goes to another screen, until it is sent. */
export interface Draft {
  text: string;
  pictures: ImageDraft;
  /** The rest of a project's question box. */
  mode: "chat" | "free" | "coordinator";
  model: string;
  withSecond: boolean;
  second: string;
}

const PREFIX = "agflow.draft.";
const open = new Map<string, Draft>();
// The drafts outlive the screens that show them.
const scope = effectScope(true);

function saved(key: string): Partial<Draft> {
  try {
    return JSON.parse(localStorage.getItem(PREFIX + key) ?? "{}") as Partial<Draft>;
  } catch {
    return {};
  }
}

/**
 * The draft of a place ("project:shop", "session:1a2b3c4d"). The text and the choices are also kept in this browser,
 * so they survive a reload or the phone closing the app; pictures are too big for that and last while the app is open.
 */
export function draftOf(key: string): Draft {
  const known = open.get(key);
  if (known) return known;
  const draft: Draft = reactive({ text: "", mode: "chat", model: "", withSecond: false, second: "", ...saved(key), pictures: new ImageDraft() });
  open.set(key, draft);
  scope.run(() =>
    watch(
      () => ({ text: draft.text, mode: draft.mode, model: draft.model, withSecond: draft.withSecond, second: draft.second }),
      (now) => {
        try {
          if (now.text) localStorage.setItem(PREFIX + key, JSON.stringify(now));
          else localStorage.removeItem(PREFIX + key);
        } catch {
          // No room or no storage: it still lasts while the app is open.
        }
      },
      { flush: "sync" },
    ),
  );
  return draft;
}

/** It was sent. */
export function clearDraft(draft: Draft): void {
  draft.text = "";
  draft.pictures.clear();
}

/** Signing out leaves nothing written behind. */
export function forgetDrafts(): void {
  for (const draft of open.values()) clearDraft(draft);
  for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) localStorage.removeItem(key);
}
