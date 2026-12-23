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
 * herdr does not say where a pane's cursor is, so it is drawn from what was typed here: where typing lands (see
 * inputEnd), moved back by ← and Inicio, forward by → and Fin, reset by Enter.
 */
const cursorBack = ref(0);
let typedLen = 0;
function trackCursor(op: { text?: string; key?: string }) {
  if (op.text !== undefined) typedLen += op.text.length;
  else if (op.key === "backspace") typedLen = Math.max(0, typedLen - 1);
  else if (op.key === "left") cursorBack.value = Math.min(typedLen, cursorBack.value + 1);
  else if (op.key === "right") cursorBack.value = Math.max(0, cursorBack.value - 1);
  else if (op.key === "ctrl+a") cursorBack.value = typedLen;
  else if (op.key === "ctrl+e") cursorBack.value = 0;
  else if (op.key === "enter" || op.key === "ctrl+c" || op.key === "ctrl+u" || op.key === "up" || op.key === "down" || op.key === "ctrl+l") {
    typedLen = 0;
    cursorBack.value = 0;
  }
}
const CURSOR = "\ue000";
/**
 * Where typing lands: a shell types at the end of its screen; an agent (Claude, Antigravity) in its input line, the
 * last line that starts with its prompt (❯ or >), which has the input box's border below it.
 */
function inputEnd(raw: string, agent: boolean): number {
  if (!agent) return raw.length;
  let end = -1;
  let start = 0;
  for (const line of raw.split("\n")) {
    const plain = line.replace(/\x1b\[[0-9;]*m/g, "").replace(/\r$/, "");
    if (/^\s*(❯|>)(\s|\u00a0|$)/.test(plain)) end = start + line.replace(/\r$/, "").length;
    start += line.length + 1;
  }
  return end;
}

/** The raw screen with a marker where the cursor is: `back` visible characters before where typing lands. */
function withCursor(raw: string, back: number, agent: boolean): string {
  const end = inputEnd(raw, agent);
  if (end < 0) return raw;
  let i = end;
  let seen = 0;
  while (i > 0 && seen < back) {
    i--;
    // Skip escape sequences walking backwards: …\x1b[…m
    if (raw[i] === "m" || raw[i] === "K") {
      const start = raw.lastIndexOf("\x1b[", i);
      if (start >= 0 && /^\x1b\[[0-9;]*[mK]$/.test(raw.slice(start, i + 1))) {
        i = start;
        continue;
      }
    }
    if (raw[i] === "\n") break;
    seen++;
  }
  return raw.slice(0, i) + CURSOR + raw.slice(i);
}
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
      const plain = line.replace(/\x1b\[[0-9;]*m/g, "").replace(/\r$/, "");
      if (plain.length < 12) return line;
      if (/^\s*[─━═]+\s*$/.test(plain)) return RULE;
      const named = /^[─━═]{6,}\s*(\S.*?)\s*[─━═]*\s*$/.exec(plain);
      return named ? `\x1b[38;5;8m── \x1b[0m${named[1]}\x1b[38;5;8m ─\x1b[0m` : line;
    })
    .join("\n");
}
const html = computed(() => {
  const showCursor = !!pane.value;
  const raw = fitRules(screen.value);
  const out = ansiToHtml(showCursor ? withCursor(raw, cursorBack.value, !!pane.value?.agent) : raw).replaceAll(RULE, '<span class="term-rule"></span>');
  return showCursor ? out.replace(/\ue000(&[a-z]+;|[^<\n\r])?/, (_m, ch: string | undefined) => `<span class="term-cursor">${ch ?? " "}</span>`) : out;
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
    const got = await api.get<{ hash: string; screen?: string; unchanged?: boolean }>(
      `/terminal/w/panes/${encodeURIComponent(p.id)}?agent=${p.agent ? 1 : 0}&since=${encodeURIComponent(hash.value)}`,
    );
    if (got.unchanged || got.screen === undefined) return;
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
function toggle(mod: "ctrl" | "alt") {
  modifier.value = modifier.value === mod ? undefined : mod;
  kb.value?.focus();
}

function push(op: Op) {
  const p = pane.value;
  if (!p) return;
  if (modifier.value && "text" in op && op.text.length) {
    const first = op.text[0]!.toLowerCase();
    const rest = op.text.slice(1);
    const combined = `${modifier.value}+${first}`;
    modifier.value = undefined;
    if (/^[a-z]$/.test(first) || (combined.startsWith("alt+") && /^[0-9.,;/-]$/.test(first))) {
      push({ key: combined });
      if (rest) push({ text: rest });
      return;
    }
  }
  // A working agent would get the keys in the middle of its turn: ask once per pane.
  if (p.agent && p.status === "working" && !allowBusy.has(p.id)) {
    confirmBusy.value = true;
    return;
  }
  queue.push(op);
  trackCursor(op);
  clearTimeout(flushTimer);
  flushTimer = setTimeout(flush, 25);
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
  kb.value?.focus();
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
    push({ key: named ?? ctrl! });
  }
}

function startTyping() {
  if (window.getSelection()?.toString()) return; // the user is selecting text to copy
  resetKb();
  kb.value?.focus({ preventScroll: true });
  stuckToBottom = true;
  toBottom();
  // Again once the keyboard has finished opening.
  setTimeout(toBottom, 350);
}

function key(name: string) {
  push({ key: name });
  kb.value?.focus();
}

async function paste() {
  try {
    const text = await navigator.clipboard.readText();
    if (text) push({ text });
    kb.value?.focus();
  } catch {
    error.value = t("terminal.pasteDenied");
  }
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
  typedLen = 0;
  cursorBack.value = 0;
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
});

const KEYS: { key: string; label: string }[] = [
  { key: "esc", label: "Esc" },
  { key: "tab", label: "Tab" },
  // Ctrl+A and Ctrl+E: start and end of the line in fish, bash, zsh and the agents' input boxes.
  { key: "ctrl+a", label: "Inicio" },
  { key: "ctrl+e", label: "Fin" },
  { key: "up", label: "↑" },
  { key: "down", label: "↓" },
  { key: "left", label: "←" },
  { key: "right", label: "→" },
  { key: "ctrl+c", label: "⌃C" },
];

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
          <pre
            ref="output"
            class="absolute inset-x-0 bottom-0 top-3 overflow-auto whitespace-pre-wrap break-words px-2 pb-2 pt-1 font-mono text-[0.78rem] leading-[1.35] text-[#cdd6f4]"
            aria-live="off"
            @scroll="onScroll"
            @click="startTyping"
            v-html="html || (pane ? '' : t('terminal.noPane'))"
          />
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
          <button v-if="pane && !focused" type="button" class="absolute inset-x-0 bottom-0 bg-[#c4a7e7]/90 py-2 text-center text-[0.88rem] font-bold text-[#11111b]" @click="startTyping">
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
        <div class="no-bar flex gap-1 overflow-x-auto p-1.5" role="toolbar" :aria-label="t('terminal.keys')">
          <button
            v-for="m in (['ctrl', 'alt'] as const)"
            :key="m"
            type="button"
            class="min-h-10 shrink-0 border px-2.5 font-mono text-[0.85rem] font-bold"
            :class="modifier === m ? 'border-[#c4a7e7] bg-[#c4a7e7] text-[#11111b]' : 'border-[#45475a] bg-[#1e1e2e] text-[#cdd6f4]'"
            :aria-pressed="modifier === m"
            @pointerdown.prevent
            @click="toggle(m)"
          >
            {{ m === "ctrl" ? "Ctrl" : "Alt" }}
          </button>
          <button
            v-for="k in KEYS"
            :key="k.key"
            type="button"
            class="min-h-10 min-w-10 shrink-0 border border-[#45475a] bg-[#1e1e2e] px-2 font-mono text-[0.85rem] font-bold text-[#cdd6f4] active:bg-[#c4a7e7] active:text-[#11111b]"
            @pointerdown.prevent
            @click="key(k.key)"
          >
            {{ k.label }}
          </button>
          <button type="button" class="min-h-10 shrink-0 border border-[#45475a] bg-[#1e1e2e] px-2 text-[0.85rem] font-bold text-[#cdd6f4]" @pointerdown.prevent @click="paste">{{ t("terminal.paste") }}</button>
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
:deep(.term-cursor) {
  background: #c4a7e7;
  color: #11111b;
  animation: blink 1.1s steps(1) infinite;
}
@keyframes blink {
  50% {
    opacity: 0.45;
  }
}
@media (prefers-reduced-motion: reduce) {
  :deep(.term-cursor) {
    animation: none;
  }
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
  .drawer-enter-active,
  .drawer-leave-active,
  .drawer-enter-active nav,
  .drawer-leave-active nav {
    transition: none;
  }
}
</style>
