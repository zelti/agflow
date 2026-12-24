<script setup lang="ts">
/**
 * The phone's terminal: one pane of the user's herdr session at a time, the same one the PC shows. The ☰ drawer
 * lists herdr's workspaces and their terminals. Reading polls the pane's screen (once a second while the page is
 * visible, and right after sending); writing sends a line, or one key from the key bar.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import TopBar from "../components/TopBar.vue";
import Icon from "../components/Icon.vue";
import SignIcon from "../components/SignIcon.vue";
import { api, ApiError } from "../api.ts";
import { ansiToHtml } from "../ansi.ts";
import { passkeysSupported, unlockWithPasskey } from "../passkey.ts";
import { t } from "../i18n.ts";

interface Pane {
  id: string;
  tab: string;
  title: string;
  cwd: string;
  agent?: string;
  status: string;
  focused: boolean;
}
interface Tab {
  id: string;
  label: string;
  number: number;
  status: string;
}
interface Workspace {
  id: string;
  label: string;
  status: string;
  activeTab: string;
  tabs: Tab[];
  panes: Pane[];
}
interface State {
  enabled: boolean;
  pairing: boolean;
  passkeys: number;
  unlocked: boolean;
}

const route = useRoute();
const router = useRouter();
const state = ref<State>();
const workspaces = ref<Workspace[]>([]);
const paneId = ref<string>(typeof route.query.pane === "string" ? route.query.pane : (localStorage.getItem("agflow.terminal.pane") ?? ""));
const screen = ref("");
const hash = ref("");
const error = ref("");
const drawer = ref(false);
const unlocking = ref(false);
const confirmBusy = ref(false);
const focused = ref(false);
const output = ref<HTMLElement>();
const kb = ref<HTMLTextAreaElement>();
let stuckToBottom = true;

const pane = computed(() => workspaces.value.flatMap((w) => w.panes).find((p) => p.id === paneId.value));
const workspace = computed(() => workspaces.value.find((w) => w.panes.some((p) => p.id === paneId.value)));
/**
 * The PC's terminal is wider than the phone, so a rule drawn across it (Claude's input box, its separators) wraps into
 * several lines of dashes. A line of only dashes becomes one rule as wide as the phone; a rule with a name in it
 * (── agflow ─) keeps the name and loses the long run before it.
 */
const RULE = "\ue001";
function fitRules(raw: string): string {
  return raw
    .split("\n")
    .map((line) => {
      const plain = plainOf(line);
      if (plain.length < 12) return line;
      if (/^\s*[─━═]+\s*$/.test(plain)) return RULE;
      const named = /^[─━═]{6,}\s*(\S.*?)\s*[─━═]*\s*$/.exec(plain);
      return named ? `\x1b[38;5;8m── \x1b[0m${named[1]}\x1b[38;5;8m ─\x1b[0m` : line;
    })
    .join("\n");
}
const toHtml = (raw: string) => ansiToHtml(raw).replaceAll(RULE, '<span class="term-rule"></span>');
const plainOf = (line: string) => line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r$/, "");

/** A raw line split after `n` visible characters (escape sequences do not count). */
function cutVisible(line: string, n: number): [string, string] {
  let i = 0;
  let seen = 0;
  while (i < line.length && seen < n) {
    if (line[i] === "\x1b") {
      const m = /^\x1b\[[0-9;?]*[A-Za-z]/.exec(line.slice(i));
      if (m) {
        i += m[0].length;
        continue;
      }
    }
    i++;
    seen++;
  }
  return [line.slice(0, i), line.slice(i)];
}

/** Whether an SGR sequence leaves the text grey: fish's autosuggestion, an agent's placeholder, dim text. */
function greyAfter(params: number[], was: boolean): boolean {
  let grey = was;
  for (let i = 0; i < params.length; i++) {
    const v = params[i]!;
    if (v === 0 || v === 22 || v === 39 || (v >= 30 && v <= 37) || (v >= 91 && v <= 97)) grey = false;
    else if (v === 2 || v === 90) grey = true;
    else if (v === 38 && params[i + 1] === 5) {
      const n = params[i + 2] ?? 0;
      grey = n === 8 || n === 59 || n === 102 || (n >= 238 && n <= 248);
      i += 2;
    } else if (v === 38 && params[i + 1] === 2) {
      const [r, g, b] = [params[i + 2] ?? 0, params[i + 3] ?? 0, params[i + 4] ?? 0];
      grey = Math.abs(r - g) < 14 && Math.abs(g - b) < 14 && r < 170;
      i += 4;
    }
  }
  return grey;
}

/** What is typed in a terminal's input line, without its grey hints. */
function typedText(tail: string): string {
  let out = "";
  let grey = false;
  let last = 0;
  const re = /\x1b\[([0-9;?]*)([A-Za-z])/g;
  for (let m = re.exec(tail); m; m = re.exec(tail)) {
    if (!grey) out += tail.slice(last, m.index);
    last = re.lastIndex;
    if (m[2] === "m") grey = greyAfter(m[1] ? m[1].split(";").map(Number) : [0], grey);
  }
  if (!grey) out += tail.slice(last);
  return out.replace(/\r$/, "").replace(/\u00a0/g, " ").trimEnd();
}

/**
 * Where the terminal takes input: an agent's line starts with its prompt (❯ or >); a shell's is its last line, or the
 * last of the bottom lines with a prompt sign when a completion list sits below it.
 */
const AGENT_PROMPT = /^\s*(?:❯|>)(?:\s|\u00a0|$)/;
const SHELL_PROMPT = /^.*?(?:❯|\$|#|%|>|»|➜|λ)(?:\s|\u00a0)/;
function findInput(lines: string[], agent: boolean): { index: number; head: string; tail: string } | undefined {
  const stop = agent ? 0 : Math.max(0, lines.length - 20);
  for (let i = lines.length - 1; i >= stop; i--) {
    const m = (agent ? AGENT_PROMPT : SHELL_PROMPT).exec(plainOf(lines[i]!));
    if (!m) continue;
    const [head, tail] = cutVisible(lines[i]!.replace(/\r$/, ""), m[0].length);
    return { index: i, head, tail };
  }
  if (agent || !lines.length) return undefined;
  return { index: lines.length - 1, head: lines[lines.length - 1]!.replace(/\r$/, ""), tail: "" };
}

/**
 * At a prompt the phone types into its own line, drawn where the terminal's input line is: a real text field, so its
 * cursor, selection and the keyboard's suggestions are the phone's own. Enter sends the whole line. Anywhere else (a
 * program running in the shell, an agent asking for a permission) keys go straight to the terminal.
 */
const atPrompt = ref(false);
/** Ctrl+R opened the history search of the shell or the agent: what is typed is for it, until Enter, Esc or Ctrl+C. */
const searching = ref(false);
const lineMode = computed(() => !!pane.value && !searching.value && (pane.value.agent ? pane.value.status !== "blocked" : atPrompt.value));
interface View {
  all?: string;
  before?: string;
  head?: string;
  after?: string;
  typed?: string;
}
const view = computed<View>(() => {
  const raw = fitRules(screen.value);
  if (!lineMode.value) return { all: toHtml(raw) };
  const lines = raw.split("\n");
  const at = findInput(lines, !!pane.value?.agent);
  if (!at) return { before: toHtml(raw), head: "❯ ", after: "", typed: "" };
  return {
    before: toHtml(lines.slice(0, at.index).join("\n")),
    head: toHtml(at.head),
    after: toHtml(lines.slice(at.index + 1).join("\n")),
    typed: typedText(at.tail),
  };
});
/** The workspace's tabs, along the top; the panes of the open tab when it is split. */
const tabs = computed(() => workspace.value?.tabs ?? []);
const tabPanes = computed(() => (pane.value && workspace.value ? workspace.value.panes.filter((p) => p.tab === pane.value!.tab) : []));
/** Every agent in every workspace, as herdr's sidebar lists them. */
const agents = computed(() => workspaces.value.flatMap((w) => w.panes.filter((p) => p.agent).map((p) => ({ pane: p, workspace: w }))));

function firstPane(w: Workspace, tab?: string): Pane | undefined {
  const inTab = w.panes.filter((p) => p.tab === (tab ?? w.activeTab));
  return inTab.find((p) => p.focused) ?? inTab[0] ?? w.panes[0];
}
function chooseTab(tab: Tab) {
  const w = workspace.value;
  const p = w && firstPane(w, tab.id);
  if (p) paneId.value = p.id;
}
function chooseWorkspace(w: Workspace) {
  const p = firstPane(w);
  if (p) choose(p.id);
}
/** herdr's status dots: working, waiting for you, done; idle is a ring, the rest nothing. */
const DOT: Record<string, string> = { working: "dot-working", blocked: "dot-blocked", done: "dot-done", idle: "dot-idle" };
const tabLabel = (tab: Tab) => tab.label;
const locked = computed(() => !!state.value && !state.value.unlocked);

function fail(e: unknown) {
  if (e instanceof ApiError && e.status === 423) {
    if (state.value) state.value.unlocked = false;
    return;
  }
  error.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
}

async function loadState() {
  state.value = await api.get<State>("/terminal/state");
}

async function loadWorkspaces() {
  try {
    workspaces.value = await api.get<Workspace[]>("/terminal/w/workspaces");
    const all = workspaces.value.flatMap((w) => w.panes);
    if (!all.some((p) => p.id === paneId.value)) paneId.value = (all.find((p) => p.focused) ?? all[0])?.id ?? "";
  } catch (e) {
    fail(e);
  }
}

async function read() {
  const p = pane.value;
  if (!p || locked.value) return;
  try {
    const got = await api.get<{ hash: string; prompt?: boolean; screen?: string; unchanged?: boolean }>(
      `/terminal/w/panes/${encodeURIComponent(p.id)}?agent=${p.agent ? 1 : 0}&since=${encodeURIComponent(hash.value)}`,
    );
    if (p.id !== paneId.value) return;
    atPrompt.value = !!got.prompt;
    if (got.unchanged || got.screen === undefined) return;
    if (screenSelection()) return; // redrawing would drop what the user is selecting to copy; the next read brings it
    hash.value = got.hash;
    screen.value = got.screen.replace(/(\r?\n[ \t]*)+$/, "");
    if (stuckToBottom) {
      await nextTick();
      output.value?.scrollTo({ top: output.value.scrollHeight });
    }
  } catch (e) {
    fail(e);
  }
}

function onScroll() {
  const el = output.value;
  if (el) stuckToBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
}

/** A quick look right after input, so typing does not wait for the next second. */
function readSoon() {
  setTimeout(() => void read(), 90);
  setTimeout(() => void read(), 350);
}

// ── Typing straight into the terminal, as in Termux ─────────────────────────
// A hidden textarea takes the phone's keyboard. Each letter, Backspace and Enter goes to the pane as it is typed;
// the terminal itself echoes it, so what you see is the pane's own screen. Sends are batched every few ms and go
// out one request at a time, in order.
type Op = { text: string } | { key: string };
const SENTINEL = "​";
let queue: Op[] = [];
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let inFlight: Promise<void> = Promise.resolve();
/** Panes where the user said yes to typing while their agent works. */
const allowBusy = new Set<string>();

/** Ctrl or Alt tapped on the key bar: the next letter goes with it (then it lets go), as in Termux. */
const modifier = ref<"ctrl" | "alt" | undefined>();
/** The text selected when it was tapped, for Ctrl then C: opening the keyboard clears the selection. */
let picked = "";
function toggle(mod: "ctrl" | "alt") {
  modifier.value = modifier.value === mod ? undefined : mod;
  picked = modifier.value ? touched : "";
  touched = "";
  if (lineMode.value) focusLine(false);
  else kb.value?.focus();
}

/** The combination just sent, shown over the screen for a moment ("Ctrl + R"). */
const sent = ref<{ label: string; id: number }>();
let sentTimer: ReturnType<typeof setTimeout> | undefined;
function showSent(name: string) {
  const [mod, letter] = name.split("+") as [string, string];
  showNote(`${mod === "ctrl" ? "Ctrl" : "Alt"} + ${letter.toUpperCase()}`);
}
function showNote(label: string) {
  sent.value = { label, id: (sent.value?.id ?? 0) + 1 };
  clearTimeout(sentTimer);
  sentTimer = setTimeout(() => (sent.value = undefined), 1000);
}

/** Queues it for the terminal; false when it was not sent. */
function push(op: Op): boolean {
  const p = pane.value;
  if (!p) return false;
  if (modifier.value && "text" in op && op.text.length) {
    const first = op.text[0]!.toLowerCase();
    const rest = op.text.slice(1);
    const combined = `${modifier.value}+${first}`;
    modifier.value = undefined;
    if (/^[a-z]$/.test(first) || (combined.startsWith("alt+") && /^[0-9.,;/-]$/.test(first))) {
      if (combined === "ctrl+c" && picked) void copy(picked);
      else if (combined === "ctrl+v") void paste(true);
      else if (push({ key: combined })) showSent(combined);
      if (rest) push({ text: rest });
      return true;
    }
  }
  // A working agent would get the keys in the middle of its turn: ask once per pane.
  if (p.agent && p.status === "working" && !allowBusy.has(p.id)) {
    confirmBusy.value = true;
    return false;
  }
  queue.push(op);
  clearTimeout(flushTimer);
  flushTimer = setTimeout(flush, 25);
  if (searching.value && "key" in op && ["enter", "esc", "ctrl+c", "ctrl+g"].includes(op.key)) endSearch(p.id);
  return true;
}

/** The search closed: the phone's line comes back with the command it left in the terminal's. */
function endSearch(id: string) {
  clearTimeout(flushTimer);
  flush();
  inFlight = inFlight.then(async () => {
    await new Promise((r) => setTimeout(r, 220));
    await read();
    if (paneId.value !== id) return;
    searching.value = false;
    line.value = view.value.typed ?? "";
  });
}

function flush() {
  const p = pane.value;
  const ops = queue;
  queue = [];
  if (!p || !ops.length) return;
  stuckToBottom = true;
  inFlight = inFlight
    .then(() => api.post(`/terminal/w/panes/${encodeURIComponent(p.id)}/type`, { ops }))
    .then(readSoon, fail);
}

function allowTyping() {
  if (pane.value) allowBusy.add(pane.value.id);
  confirmBusy.value = false;
  if (pendingSend) {
    pendingSend = false;
    submitLine();
    lineEl.value?.focus();
  } else kb.value?.focus();
}

function resetKb() {
  const el = kb.value;
  if (!el) return;
  el.value = SENTINEL;
  el.setSelectionRange(1, 1);
}

/** Text the keyboard is still composing (word suggestions), already sent letter by letter. */
let composed = "";
function sendDiff(next: string) {
  let same = 0;
  while (same < composed.length && same < next.length && composed[same] === next[same]) same++;
  for (let i = same; i < composed.length; i++) push({ key: "backspace" });
  if (next.length > same) push({ text: next.slice(same) });
  composed = next;
}

function onBeforeInput(e: InputEvent) {
  if (e.isComposing || e.inputType === "insertCompositionText") return; // handled by onInput
  if (e.inputType === "insertText" || e.inputType === "insertReplacementText") push({ text: e.data ?? e.dataTransfer?.getData("text/plain") ?? "" });
  else if (e.inputType === "insertLineBreak" || e.inputType === "insertParagraph") push({ key: "enter" });
  else if (e.inputType === "deleteContentBackward" || e.inputType === "deleteWordBackward") push({ key: "backspace" });
  else if (e.inputType === "insertFromPaste") push({ text: e.dataTransfer?.getData("text/plain") ?? e.data ?? "" });
  else return;
  e.preventDefault();
  resetKb();
}

function onInput(e: Event) {
  const el = kb.value;
  if (!el) return;
  if ((e as InputEvent).isComposing) sendDiff(el.value.replace(SENTINEL, ""));
  else if (el.value !== SENTINEL) {
    // Something slipped past beforeinput (an older keyboard): send what is there.
    sendDiff(el.value.replace(SENTINEL, ""));
    composed = "";
    resetKb();
  }
}

function onCompositionEnd(e: CompositionEvent) {
  sendDiff(e.data ?? "");
  composed = "";
  setTimeout(resetKb, 0);
}

const HARD_KEYS: Record<string, string> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Tab: "tab", Escape: "esc", Home: "ctrl+a", End: "ctrl+e", Delete: "delete", PageUp: "pageup", PageDown: "pagedown" };
function onKeyDown(e: KeyboardEvent) {
  if (e.isComposing) return;
  const named = HARD_KEYS[e.key];
  const ctrl = e.ctrlKey && /^[a-z]$/i.test(e.key) ? `ctrl+${e.key.toLowerCase()}` : undefined;
  if (named || (ctrl && ["c", "d", "l", "z", "r", "a", "e", "u", "w"].includes(e.key.toLowerCase()))) {
    e.preventDefault();
    if (push({ key: named ?? ctrl! }) && !named) showSent(ctrl!);
  }
}

function startTyping() {
  if (window.getSelection()?.toString()) return; // the user is selecting text to copy
  if (lineMode.value) focusLine();
  else {
    resetKb();
    kb.value?.focus({ preventScroll: true });
  }
  stuckToBottom = true;
  toBottom();
  // Again once the keyboard has finished opening.
  setTimeout(toBottom, 350);
}

// ── The phone's own input line ─────────────────────────────────────────────
const line = ref("");
const lineEl = ref<HTMLTextAreaElement>();
const lineFocused = ref(false);
let pendingSend = false;

function focusLine(atEnd = true) {
  const el = lineEl.value;
  if (!el) return;
  el.focus({ preventScroll: true });
  if (atEnd) el.setSelectionRange(el.value.length, el.value.length);
}
function grow() {
  const el = lineEl.value;
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
}
watch(line, () => void nextTick(grow));
// Until the phone takes the line, it shows what the terminal's own line has (typed on the PC, or after Tab or ↑).
watch(
  () => view.value.typed,
  (typed) => {
    if (!lineFocused.value && !syncing) line.value = typed ?? "";
  },
);
// Moving between a prompt and a running program keeps the keyboard where typing goes.
watch(lineMode, async (on) => {
  if (!focused.value) return;
  await nextTick();
  if (on) focusLine();
  else {
    resetKb();
    kb.value?.focus({ preventScroll: true });
  }
});

/** Enter: the whole line to the terminal, replacing what its own line had. */
function submitLine() {
  const p = pane.value;
  if (!p) return;
  if (p.agent && p.status === "working" && !allowBusy.has(p.id)) {
    pendingSend = true;
    confirmBusy.value = true;
    return;
  }
  const text = line.value;
  const clear = !!view.value.typed;
  line.value = "";
  remember(p, text);
  stuckToBottom = true;
  inFlight = inFlight
    .then(() => api.post(`/terminal/w/panes/${encodeURIComponent(p.id)}/send`, { text, agent: !!p.agent, clear }))
    .then(readSoon, fail);
}

/**
 * Keys that work on the terminal's own line (Tab completes, ↑ ↓ walk its history, Ctrl+R searches): the phone's
 * line goes there first, then the key; then the phone's line takes back what the terminal shows.
 */
let syncing = false;
function lineKey(name: string) {
  const p = pane.value;
  if (!p) return;
  const ops: Op[] = [];
  if (line.value || view.value.typed) ops.push({ key: "ctrl+u" });
  if (line.value) ops.push({ text: line.value });
  ops.push({ key: name });
  if (name === "ctrl+r") {
    // From here on the letters are for the search. The focus moves now, so the phone's keyboard stays open.
    resetKb();
    kb.value?.focus({ preventScroll: true });
    searching.value = true;
    line.value = "";
    stuckToBottom = true;
    inFlight = inFlight.then(() => api.post(`/terminal/w/panes/${encodeURIComponent(p.id)}/type`, { ops })).then(readSoon, fail);
    return;
  }
  syncing = true;
  inFlight = inFlight
    .then(() => api.post(`/terminal/w/panes/${encodeURIComponent(p.id)}/type`, { ops }))
    .then(async () => {
      await new Promise((r) => setTimeout(r, 220));
      await read();
      line.value = view.value.typed ?? "";
      await nextTick();
      if (lineFocused.value) focusLine();
    }, fail)
    .finally(() => {
      syncing = false;
    });
}

function onLineKey(e: KeyboardEvent) {
  if (e.isComposing) return;
  const single = !line.value.includes("\n");
  if (e.key === "Enter" && !e.shiftKey) submitLine();
  else if (e.key === "Tab") lineKey("tab");
  else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && single) lineKey(e.key === "ArrowUp" ? "up" : "down");
  else if (e.key === "Escape") direct("esc");
  else if (e.ctrlKey && e.key.toLowerCase() === "c" && !(lineEl.value && lineEl.value.selectionStart !== lineEl.value.selectionEnd)) {
    line.value = "";
    if (direct("ctrl+c")) showSent("ctrl+c");
  } else if (e.ctrlKey && /^[a-z]$/i.test(e.key) && !["a", "c", "v", "x", "z", "y"].includes(e.key.toLowerCase())) {
    lineKey(`ctrl+${e.key.toLowerCase()}`);
    showSent(`ctrl+${e.key.toLowerCase()}`);
  } else return;
  e.preventDefault();
}

/** The line as it was before a letter meant for Ctrl or Alt that the keyboard would not let us stop. */
let beforeLetter: { value: string; start: number; end: number } | undefined;
function onLineBefore(e: InputEvent) {
  beforeLetter = undefined;
  if (e.inputType === "insertLineBreak" || e.inputType === "insertParagraph") {
    e.preventDefault();
    submitLine();
  } else if (modifier.value && e.inputType === "insertText" && e.data) {
    // Ctrl or Alt from the key bar, then a letter: that key goes to the terminal.
    e.preventDefault();
    lineCombined(e.data[0]!);
  } else if (modifier.value && e.inputType === "insertCompositionText" && lineEl.value) {
    // Android's keyboards write letters as part of a word being composed, which cannot be prevented: onLineInput undoes it.
    beforeLetter = { value: lineEl.value.value, start: lineEl.value.selectionStart, end: lineEl.value.selectionEnd };
  }
}
function onLineInput() {
  const el = lineEl.value;
  const was = beforeLetter;
  beforeLetter = undefined;
  if (!el || !was) return;
  // The keyboard may rewrite the whole word it is composing: the letter is the last one before what follows it.
  const end = el.value.length - (was.value.length - was.end);
  if (end <= was.start) return;
  const letter = el.value[end - 1]!;
  el.value = was.value;
  el.setSelectionRange(was.end, was.end);
  line.value = was.value;
  lineCombined(letter);
}
function lineCombined(letter: string) {
  const first = letter.toLowerCase();
  const combined = `${modifier.value}+${first}`;
  modifier.value = undefined;
  if (combined === "ctrl+c" && picked) void copy(picked);
  else if (combined === "ctrl+c") {
    line.value = "";
    if (lineEl.value) lineEl.value.value = ""; // v-model skips the field while a word is being composed
    if (direct("ctrl+c")) showSent(combined);
  } else if (combined === "ctrl+v") void paste(true);
  else if (/^[a-z]$/.test(first) || (combined.startsWith("alt+") && /^[0-9.,;/-]$/.test(first))) {
    lineKey(combined);
    showSent(combined);
  }
}

/** A key straight to the terminal, the phone's line left as it is. */
function direct(name: string): boolean {
  return push({ key: name });
}

function moveCaret(name: string) {
  const el = lineEl.value;
  if (!el) return;
  const at = el.selectionStart;
  const lineStart = el.value.lastIndexOf("\n", at - 1) + 1;
  const lineEnd = el.value.indexOf("\n", at) < 0 ? el.value.length : el.value.indexOf("\n", at);
  const to = name === "left" ? Math.max(0, at - 1) : name === "right" ? Math.min(el.value.length, el.selectionEnd + 1) : name === "ctrl+a" ? lineStart : lineEnd;
  el.setSelectionRange(to, to);
}

/** The text selected on the terminal's screen (not in the phone's line). */
function screenSelection(): string {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !output.value?.contains(sel.anchorNode)) return "";
  if (document.activeElement === lineEl.value) return "";
  return sel.toString();
}
function lineSelection(): string {
  const el = lineEl.value;
  return el && document.activeElement === el ? el.value.slice(el.selectionStart, el.selectionEnd) : "";
}
/** What was selected when the finger touched the bar: the tap itself may clear the selection. */
let touched = "";
const noteSelection = () => (touched = screenSelection() || lineSelection());

/** Ctrl+C with text selected copies it to the phone instead of stopping what runs, as Windows' terminal does. */
async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text.replace(/\u00a0/g, " ").replace(/[ \t]+$/gm, ""));
    showNote(t("terminal.copied"));
    const el = lineEl.value;
    if (el && document.activeElement === el) el.setSelectionRange(el.selectionEnd, el.selectionEnd);
    else window.getSelection()?.removeAllRanges();
  } catch {
    error.value = t("terminal.copyDenied");
  }
}

function key(name: string) {
  const selected = touched || screenSelection() || lineSelection();
  touched = "";
  if (name === "ctrl+c" && selected) return void copy(selected);
  if (!lineMode.value) {
    if (push({ key: name }) && name === "ctrl+c") showSent(name);
    kb.value?.focus();
    return;
  }
  if (["left", "right", "ctrl+a", "ctrl+e"].includes(name)) moveCaret(name);
  else if (name === "tab" || name === "up" || name === "down") lineKey(name);
  else if (name === "ctrl+c") {
    line.value = "";
    if (direct(name)) showSent(name);
  } else direct(name);
  focusLine(false);
}

/** What the phone copied, not the PC. Ctrl+V does it too: sent as a key, the terminal would not paste the phone's text. */
async function paste(combo = false) {
  try {
    const text = await navigator.clipboard.readText();
    if (!text) return;
    if (combo) showSent("ctrl+v");
    const el = lineEl.value;
    if (lineMode.value && el) {
      el.setRangeText(text, el.selectionStart, el.selectionEnd, "end");
      line.value = el.value;
      focusLine(false);
    } else {
      push({ text });
      kb.value?.focus();
    }
  } catch {
    error.value = t("terminal.pasteDenied");
  }
}

// ── Suggestions above the keyboard ─────────────────────────────────────────
// A shell: its fish history (filtered on the PC, only the matches come) and agflow's commands. An agent: its slash
// commands, and the short messages sent to it from this phone.
const CREW = [
  ".agflow/crew ticket mine",
  ".agflow/crew ticket available",
  ".agflow/crew ticket show ",
  ".agflow/crew ticket take ",
  ".agflow/crew ticket finish ",
  ".agflow/crew wt list",
  ".agflow/crew wt url ",
  ".agflow/crew wt publish ",
  ".agflow/crew wt unpublish ",
  ".agflow/crew wt test ",
  ".agflow/crew check",
];
const SLASH = ["/clear", "/compact", "/model", "/status", "/usage", "/context", "/plan", "/resume", "/cost", "/help"];
const recentKey = (agent: string) => `agflow.terminal.recent.${agent}`;
function recent(agent: string): string[] {
  try {
    return JSON.parse(localStorage.getItem(recentKey(agent)) ?? "[]") as string[];
  } catch {
    return [];
  }
}
function remember(p: Pane, text: string) {
  const short = text.trim();
  if (!p.agent || !short || short.length > 50 || short.startsWith("/")) return;
  localStorage.setItem(recentKey(p.agent), JSON.stringify([short, ...recent(p.agent).filter((m) => m !== short)].slice(0, 10)));
}

const suggestions = ref<string[]>([]);
let suggestTimer: ReturnType<typeof setTimeout> | undefined;
watch([line, lineFocused, () => pane.value?.id], () => {
  clearTimeout(suggestTimer);
  suggestTimer = setTimeout(() => void suggest(), 160);
});
async function suggest() {
  const p = pane.value;
  const q = line.value;
  if (!p || !lineMode.value || !lineFocused.value || q.includes("\n")) {
    suggestions.value = [];
    return;
  }
  if (p.agent) {
    const pool = q.startsWith("/") ? SLASH : recent(p.agent);
    suggestions.value = pool.filter((s) => s.startsWith(q) && s !== q).slice(0, 8);
    return;
  }
  const got = await api.post<{ commands: string[] }>("/terminal/w/history", { q, limit: 8 }).catch(() => ({ commands: [] as string[] }));
  if (line.value !== q) return;
  const crew = q.length >= 2 ? CREW.filter((c) => c.startsWith(q) && c !== q) : [];
  suggestions.value = [...new Set([...crew, ...got.commands])].slice(0, 8);
}
/** Two rows that scroll as one; the best matches (the first ones) start both. */
const suggestionRows = computed(() => [0, 1].map((row) => suggestions.value.filter((_, i) => i % 2 === row)).filter((r) => r.length));
function takeSuggestion(s: string) {
  line.value = s;
  suggestions.value = [];
  void nextTick(() => focusLine());
}

async function newTerminal(w: Workspace) {
  error.value = "";
  try {
    const got = await api.post<{ pane: string | null }>(`/terminal/w/workspaces/${encodeURIComponent(w.id)}/tab`);
    await loadWorkspaces();
    if (got.pane) choose(got.pane);
  } catch (e) {
    fail(e);
  }
}

function choose(id: string) {
  paneId.value = id;
  drawer.value = false;
}

async function unlock() {
  unlocking.value = true;
  error.value = "";
  try {
    await unlockWithPasskey();
    await loadState();
    await loadWorkspaces();
    await read();
  } catch (e) {
    error.value = e instanceof Error && e.name === "NotAllowedError" ? t("terminal.cancelled") : t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    unlocking.value = false;
  }
}

async function lockNow() {
  await api.post("/terminal/lock").catch(() => {});
  await loadState();
}

watch(paneId, (id) => {
  if (!id) return;
  localStorage.setItem("agflow.terminal.pane", id);
  void router.replace({ query: { pane: id } });
  screen.value = "";
  hash.value = "";
  stuckToBottom = true;
  atPrompt.value = false;
  searching.value = false;
  line.value = "";
  void read();
});

// A swipe from the left edge opens the drawer; a swipe left closes it.
let touchX = -1;
let touchY = 0;
function touchStart(e: TouchEvent) {
  const p = e.touches[0];
  if (!p) return;
  touchX = drawer.value || p.clientX < 28 ? p.clientX : -1;
  touchY = p.clientY;
}
function touchEnd(e: TouchEvent) {
  const p = e.changedTouches[0];
  if (!p || touchX < 0 || !state.value?.unlocked) return;
  const dx = p.clientX - touchX;
  if (Math.abs(p.clientY - touchY) > 60) return;
  if (!drawer.value && dx > 60) drawer.value = true;
  else if (drawer.value && dx < -60) drawer.value = false;
  touchX = -1;
}

// The terminal is pinned to the visible viewport: when the phone's keyboard opens, the page does not slide and
// leave a gap; the key bar sits right on the keyboard, and the screen goes to its last line.
const frame = ref<Record<string, string>>({ top: "0px", height: "100dvh" });
const fitViewport = () => {
  const vv = window.visualViewport;
  if (vv) frame.value = { top: `${vv.offsetTop}px`, height: `${vv.height}px` };
  if (focused.value || stuckToBottom) toBottom();
};
function toBottom() {
  void nextTick(() => output.value?.scrollTo({ top: output.value.scrollHeight }));
}

let readTimer: ReturnType<typeof setInterval> | undefined;
let listTimer: ReturnType<typeof setInterval> | undefined;
onMounted(async () => {
  window.visualViewport?.addEventListener("resize", fitViewport);
  window.visualViewport?.addEventListener("scroll", fitViewport);
  document.documentElement.style.background = "#11111b";
  fitViewport();
  try {
    await loadState();
    if (state.value?.unlocked) {
      await loadWorkspaces();
      await read();
    }
  } catch (e) {
    fail(e);
  }
  readTimer = setInterval(() => {
    if (!document.hidden) void read();
  }, 1000);
  listTimer = setInterval(() => {
    if (!document.hidden && !locked.value && state.value?.enabled) void loadWorkspaces();
  }, 5000);
});
onBeforeUnmount(() => {
  window.visualViewport?.removeEventListener("resize", fitViewport);
  window.visualViewport?.removeEventListener("scroll", fitViewport);
  document.documentElement.style.background = "";
  clearInterval(readTimer);
  clearInterval(listTimer);
  clearTimeout(sentTimer);
});

type BarKey = { key: string; label: string } | { mod: "ctrl" | "alt"; label: string } | { paste: true };
/** Two rows of six, all in sight: the right half is the arrows as on a keyboard, with Inicio and Fin in its corners. */
const KEYS: BarKey[] = [
  { key: "esc", label: "Esc" },
  { key: "tab", label: "Tab" },
  { key: "ctrl+c", label: "Ctrl+C" },
  // Ctrl+A and Ctrl+E: start and end of the line in fish, bash, zsh and the agents' input boxes.
  { key: "ctrl+a", label: "Inicio" },
  { key: "up", label: "↑" },
  { key: "ctrl+e", label: "Fin" },
  { mod: "ctrl", label: "Ctrl" },
  { mod: "alt", label: "Alt" },
  { paste: true },
  { key: "left", label: "←" },
  { key: "down", label: "↓" },
  { key: "right", label: "→" },
];
function tapKey(k: BarKey) {
  if ("key" in k) key(k.key);
  else if ("mod" in k) toggle(k.mod);
  else void paste();
}

const STATUS: Record<string, string> = { working: "terminal.working", blocked: "terminal.waiting", idle: "terminal.ready", done: "terminal.ready" };
const statusText = (p: Pane) => {
  const where = p.cwd.replace(/^\/home\/[^/]+/, "~");
  const key = STATUS[p.status];
  return p.agent ? `${p.agent} · ${key ? t(key as Parameters<typeof t>[0]) : p.status}` : where;
};
</script>

<template>
  <div class="fixed inset-x-0 flex flex-col overflow-hidden" :class="state?.unlocked ? 'bg-[#11111b]' : 'bg-plate'" :style="frame" @touchstart.passive="touchStart" @touchend.passive="touchEnd">
    <TopBar back="/" :title="workspace?.label ?? t('terminal.title')" :sub="workspace ? t('terminal.title') : undefined" />

    <!-- ☰ and the workspace's tabs; the tabs slide sideways when they do not fit -->
    <div v-if="state?.unlocked" class="hx flex min-h-11 items-stretch border-b border-[#313244]">
      <button type="button" class="grid w-11 shrink-0 place-items-center border-r border-[#313244] text-[#c4a7e7]" :aria-label="t('terminal.menu')" :aria-expanded="drawer" @click="drawer = true">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M3 4h7v16H3ZM14 7h7M14 12h7M14 17h5" /></svg>
      </button>
      <div class="no-bar flex min-w-0 flex-1 snap-x overflow-x-auto" role="tablist" :aria-label="t('terminal.tabs')">
        <button
          v-for="tab in tabs"
          :key="tab.id"
          type="button"
          role="tab"
          class="flex max-w-[11rem] shrink-0 snap-start items-center gap-1.5 border-r border-[#313244] px-3 font-mono text-[0.82rem]"
          :class="pane?.tab === tab.id ? 'bg-[#c4a7e7] font-bold text-[#11111b]' : 'text-[#a6adc8]'"
          :aria-selected="pane?.tab === tab.id"
          @click="chooseTab(tab)"
        >
          <span v-if="DOT[tab.status]" class="dot" :class="DOT[tab.status]" aria-hidden="true" />
          <span class="truncate">{{ tabLabel(tab) }}</span>
        </button>
        <button v-if="workspace" type="button" class="shrink-0 px-3.5 font-mono text-[1rem] text-[#a6adc8]" :aria-label="t('terminal.new')" @click="newTerminal(workspace)">+</button>
      </div>
    </div>
    <!-- A split tab: its panes -->
    <div v-if="state?.unlocked && tabPanes.length > 1" class="hx no-bar flex gap-1 overflow-x-auto border-b border-[#313244] px-2 py-1.5">
      <button
        v-for="p in tabPanes"
        :key="p.id"
        type="button"
        class="shrink-0 border px-2 py-0.5 font-mono text-[0.78rem]"
        :class="p.id === paneId ? 'border-[#c4a7e7] text-[#c4a7e7]' : 'border-[#45475a] text-[#a6adc8]'"
        @click="paneId = p.id"
      >
        {{ p.agent ?? p.title }}
      </button>
    </div>

    <!-- Not available, or locked: say why and what to do -->
    <main v-if="!state || !state.enabled || locked" class="mx-auto w-full max-w-xl flex-1 overflow-auto px-4 pt-6">
      <p v-if="!state" class="text-ink-2">{{ t("terminal.loading") }}</p>
      <div v-else-if="!state.enabled" class="flex flex-col gap-3 border-2 border-ink bg-white p-4">
        <p class="font-bold">{{ t("terminal.off") }}</p>
        <p class="text-ink-2">{{ t("terminal.offHint") }}</p>
        <code class="bg-plate-2 px-2 py-1 font-mono">agflow terminal enable</code>
      </div>
      <div v-else-if="!state.passkeys" class="flex flex-col gap-3 border-2 border-ink bg-white p-4">
        <p class="font-bold">{{ t("terminal.noPasskey") }}</p>
        <p class="text-ink-2">{{ t("terminal.noPasskeyHint") }}</p>
        <RouterLink to="/settings" class="btn btn-ink self-start"><Icon name="settings" /> {{ t("nav.settings") }}</RouterLink>
      </div>
      <div v-else class="flex flex-col gap-3 border-2 border-ink bg-white p-4">
        <p class="flex items-center gap-2.5 font-bold"><SignIcon sign="must" :size="24" /> {{ t("terminal.locked") }}</p>
        <p class="text-ink-2">{{ t("terminal.lockedHint") }}</p>
        <button class="btn btn-ink self-start" :disabled="unlocking || !passkeysSupported()" @click="unlock">
          <Icon name="check" /> {{ unlocking ? t("terminal.unlocking") : t("terminal.unlock") }}
        </button>
        <p v-if="!passkeysSupported()" class="text-[0.9rem] text-stop">{{ t("terminal.unsupported") }}</p>
      </div>
      <p v-if="error" role="alert" class="mt-3 font-bold text-stop">{{ error }}</p>
    </main>

    <template v-else>
      <!-- The pane's screen in a box named like herdr's: tap it and type, the keys go straight to the terminal -->
      <div class="hx relative min-h-0 flex-1 p-1.5">
        <div class="relative h-full border-[1.5px]" :class="focused ? 'border-[#c4a7e7]' : 'border-[#45475a]'">
          <span v-if="pane" class="absolute -top-[0.7rem] left-2.5 z-10 max-w-[70%] truncate bg-[#11111b] px-1.5 font-mono text-[0.8rem] font-bold" :class="focused ? 'text-[#c4a7e7]' : 'text-[#a6adc8]'">
            {{ pane.agent ?? pane.title }}<template v-if="pane.agent"> · {{ statusText(pane).split(" · ")[1] }}</template>
          </span>
          <div
            ref="output"
            class="absolute inset-x-0 bottom-0 top-3 overflow-auto whitespace-pre-wrap break-words px-2 pb-2 pt-1 font-mono text-[0.78rem] leading-[1.35] text-[#cdd6f4]"
            aria-live="off"
            @scroll="onScroll"
            @click="startTyping"
          >
            <div v-if="view.all !== undefined" v-html="view.all || (pane ? '' : t('terminal.noPane'))" />
            <template v-else>
              <div v-if="view.before" v-html="view.before" />
              <!-- The terminal's input line, typed on the phone -->
              <div class="flex items-start">
                <span class="shrink-0" v-html="view.head" />
                <textarea
                  ref="lineEl"
                  v-model="line"
                  rows="1"
                  class="term-line min-w-0 flex-1 resize-none overflow-hidden border-0 bg-transparent p-0 font-mono text-[length:inherit] leading-[inherit] text-[#cdd6f4] caret-[#c4a7e7] outline-none placeholder:text-[#6c7086]"
                  :placeholder="lineFocused ? '' : t('terminal.typeHere')"
                  :aria-label="t('terminal.input')"
                  autocomplete="off"
                  autocapitalize="off"
                  spellcheck="false"
                  enterkeyhint="send"
                  @keydown="onLineKey"
                  @beforeinput="onLineBefore"
                  @input="onLineInput"
                  @focus="(lineFocused = true), (focused = true)"
                  @blur="(lineFocused = false), (focused = false)"
                  @click.stop
                />
              </div>
              <div v-if="view.after" v-html="view.after" />
            </template>
          </div>
          <textarea
            ref="kb"
            class="absolute bottom-0 left-0 h-8 w-8 resize-none border-0 bg-transparent p-0 text-transparent caret-transparent opacity-0"
            :aria-label="t('terminal.input')"
            autocomplete="off"
            autocorrect="off"
            autocapitalize="off"
            spellcheck="false"
            enterkeyhint="enter"
            @beforeinput="onBeforeInput"
            @input="onInput"
            @compositionstart="composed = ''"
            @compositionend="onCompositionEnd"
            @keydown="onKeyDown"
            @focus="focused = true"
            @blur="focused = false"
          />
          <Transition name="sent">
            <div v-if="sent" :key="sent.id" role="status" class="pointer-events-none absolute inset-x-0 top-[22%] z-20 flex justify-center">
              <span class="border-2 border-black bg-[#313244] p-1"><span class="block border-2 border-white px-5 py-2 font-mono text-[1.6rem] font-bold leading-none text-white">{{ sent.label }}</span></span>
            </div>
          </Transition>
          <button v-if="pane && !focused && !lineMode" type="button" class="absolute inset-x-0 bottom-0 bg-[#c4a7e7]/90 py-2 text-center text-[0.88rem] font-bold text-[#11111b]" @click="startTyping">
            {{ t("terminal.tapToType") }}
          </button>
        </div>
      </div>

      <!-- Extra keys, above the phone's keyboard -->
      <div class="hx border-t border-[#313244]" style="padding-bottom: env(safe-area-inset-bottom)">
        <p v-if="error" role="alert" class="px-3 pt-1.5 text-[0.85rem] font-bold text-[#f38ba8]">{{ error }}</p>
        <div v-if="confirmBusy" class="flex flex-wrap items-center gap-2 bg-[#f9e2af] px-2 py-2 text-[0.9rem] text-[#11111b]" role="alert">
          <SignIcon sign="warn" :size="20" />
          <span class="min-w-0 flex-1 font-bold">{{ t("terminal.busy", { agent: pane?.agent ?? "" }) }}</span>
          <button class="btn btn-ink min-h-9 px-3 py-1" @click="allowTyping">{{ t("terminal.sendAnyway") }}</button>
          <button class="btn min-h-9 px-3 py-1" @click="confirmBusy = false">{{ t("terminal.cancel") }}</button>
        </div>
        <p v-else-if="pane?.status === 'blocked'" class="px-3 pt-1.5 text-[0.85rem] font-bold text-[#f38ba8]">{{ t("terminal.blocked") }}</p>
        <!-- Suggestions: tap one to put it in the line -->
        <div v-if="suggestions.length && lineFocused" class="no-bar overflow-x-auto px-1.5 pt-1.5" role="group" :aria-label="t('terminal.suggestions')">
          <div class="flex w-max flex-col gap-1">
            <div v-for="(row, i) in suggestionRows" :key="i" class="flex gap-1">
              <button
                v-for="sug in row"
                :key="sug"
                type="button"
                class="min-h-8 max-w-[15rem] shrink-0 truncate border border-[#313244] bg-[#181825] px-2 font-mono text-[0.72rem] text-[#cdd6f4]"
                @pointerdown.prevent
                @click="takeSuggestion(sug)"
              >
                {{ sug }}
              </button>
            </div>
          </div>
        </div>
        <div class="grid max-w-xl grid-cols-6 gap-1 p-1.5" role="toolbar" :aria-label="t('terminal.keys')">
          <button
            v-for="(k, i) in KEYS"
            :key="i"
            type="button"
            class="min-h-9 min-w-0 border font-bold active:bg-[#c4a7e7] active:text-[#11111b]"
            :class="[
              'mod' in k && modifier === k.mod ? 'border-[#c4a7e7] bg-[#c4a7e7] text-[#11111b]' : 'border-[#45475a] bg-[#1e1e2e] text-[#cdd6f4]',
              'label' in k && k.label.length === 1 ? 'font-sans text-[1.1rem] leading-none' : 'font-mono text-[0.78rem]',
            ]"
            :aria-pressed="'mod' in k ? modifier === k.mod : undefined"
            @pointerdown.prevent="noteSelection"
            @click="tapKey(k)"
          >
            {{ "paste" in k ? t("terminal.paste") : k.label }}
          </button>
        </div>
      </div>
    </template>

    <!-- ☰ herdr's sidebar: spaces, then every agent -->
    <Transition name="drawer">
      <div v-if="drawer" class="fixed inset-0 z-30 flex" @keydown.esc="drawer = false">
        <nav class="hx flex h-full w-[82%] max-w-xs flex-col overflow-y-auto border-r border-[#45475a] font-mono" :aria-label="t('terminal.menu')" style="padding-top: env(safe-area-inset-top)">
          <h2 class="px-4 pb-1 pt-4 text-[0.85rem] text-[#a6adc8]">{{ t("terminal.spaces") }}</h2>
          <ul>
            <li v-for="w in workspaces" :key="w.id">
              <button
                type="button"
                class="flex w-full items-start gap-2.5 px-4 py-2 text-left"
                :class="w.id === workspace?.id ? 'bg-[#1e1e2e]' : ''"
                :aria-current="w.id === workspace?.id ? 'true' : undefined"
                @click="chooseWorkspace(w)"
              >
                <span class="dot mt-[0.45rem]" :class="DOT[w.status] ?? 'dot-none'" aria-hidden="true" />
                <span class="min-w-0 flex-1">
                  <span class="block truncate font-bold text-[#cdd6f4]">{{ w.label }}</span>
                  <span class="block truncate text-[0.78rem] text-[#a6adc8]">{{ t("terminal.tabCount", { n: w.tabs.length }) }}</span>
                </span>
              </button>
            </li>
          </ul>
          <h2 class="mt-2 border-t border-[#313244] px-4 pb-1 pt-3 text-[0.85rem] text-[#a6adc8]">{{ t("terminal.agents") }}</h2>
          <p v-if="!agents.length" class="px-4 py-2 text-[0.8rem] text-[#6c7086]">{{ t("terminal.noAgents") }}</p>
          <ul>
            <li v-for="a in agents" :key="a.pane.id">
              <button
                type="button"
                class="flex w-full items-start gap-2.5 px-4 py-2 text-left"
                :class="a.pane.id === paneId ? 'bg-[#1e1e2e]' : ''"
                @click="choose(a.pane.id)"
              >
                <span class="dot mt-[0.45rem]" :class="DOT[a.pane.status] ?? 'dot-none'" aria-hidden="true" />
                <span class="min-w-0 flex-1">
                  <span class="block truncate font-bold text-[#cdd6f4]">{{ a.workspace.label }}</span>
                  <span class="block truncate text-[0.78rem]" :class="`st-${a.pane.status}`">{{ statusText(a.pane) }}</span>
                </span>
              </button>
            </li>
          </ul>
          <div class="mt-auto border-t border-[#313244] p-3">
            <button type="button" class="w-full border border-[#45475a] py-2 text-[0.85rem] font-bold text-[#cdd6f4]" @click="lockNow">{{ t("terminal.lock") }}</button>
          </div>
        </nav>
        <button class="flex-1 bg-black/50" :aria-label="t('terminal.closeMenu')" @click="drawer = false" />
      </div>
    </Transition>
  </div>
</template>

<style scoped>
/* herdr's look: a dark base, lavender for what is chosen, a coloured dot per agent state. */
.hx {
  background: #11111b;
  color: #cdd6f4;
}
.no-bar {
  scrollbar-width: none;
}
.no-bar::-webkit-scrollbar {
  display: none;
}
:deep(.term-rule) {
  display: inline-block;
  width: 100%;
  vertical-align: middle;
  border-top: 1px solid #45475a;
}
.dot {
  display: inline-block;
  width: 0.55rem;
  height: 0.55rem;
  border-radius: 9999px;
  flex-shrink: 0;
}
.dot-working {
  background: #f9e2af;
}
.dot-blocked {
  background: #f38ba8;
  box-shadow: 0 0 0 2px #11111b, 0 0 0 3px #f38ba8;
}
.dot-done {
  background: #94e2d5;
}
.dot-idle {
  border: 1.5px solid #a6adc8;
}
.dot-none {
  background: #45475a;
}
.st-working {
  color: #f9e2af;
}
.st-blocked {
  color: #f38ba8;
}
.st-done {
  color: #94e2d5;
}
.st-idle,
.st-unknown {
  color: #a6adc8;
}
.sent-leave-active {
  transition: opacity 0.2s ease;
}
.sent-leave-to {
  opacity: 0;
}
.drawer-enter-active,
.drawer-leave-active {
  transition: opacity 0.18s ease;
}
.drawer-enter-active nav,
.drawer-leave-active nav {
  transition: transform 0.18s ease;
}
.drawer-enter-from,
.drawer-leave-to {
  opacity: 0;
}
.drawer-enter-from nav,
.drawer-leave-to nav {
  transform: translateX(-100%);
}
@media (prefers-reduced-motion: reduce) {
  .sent-leave-active,
  .drawer-enter-active,
  .drawer-leave-active,
  .drawer-enter-active nav,
  .drawer-leave-active nav {
    transition: none;
  }
}
</style>
