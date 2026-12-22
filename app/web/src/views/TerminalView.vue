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
interface Workspace {
  id: string;
  label: string;
  status: string;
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
const html = computed(() => ansiToHtml(screen.value));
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
    screen.value = got.screen.replace(/\s+$/, "");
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

const HARD_KEYS: Record<string, string> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Tab: "tab", Escape: "esc", Home: "home", End: "end", Delete: "delete", PageUp: "pageup", PageDown: "pagedown" };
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
  kb.value?.focus();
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

// The page's height follows the visible viewport, so the input stays above the phone's keyboard.
const height = ref("100dvh");
const fitViewport = () => {
  if (window.visualViewport) height.value = `${window.visualViewport.height}px`;
};

let readTimer: ReturnType<typeof setInterval> | undefined;
let listTimer: ReturnType<typeof setInterval> | undefined;
onMounted(async () => {
  window.visualViewport?.addEventListener("resize", fitViewport);
  fitViewport();
  try {
    await loadState();
    if (state.value?.unlocked) await loadWorkspaces();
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
  clearInterval(readTimer);
  clearInterval(listTimer);
});

const KEYS: { key: string; label: string }[] = [
  { key: "esc", label: "Esc" },
  { key: "tab", label: "Tab" },
  { key: "home", label: "Inicio" },
  { key: "end", label: "Fin" },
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
  <div class="flex flex-col overflow-hidden bg-plate" :style="{ height }" @touchstart.passive="touchStart" @touchend.passive="touchEnd">
    <TopBar back="/" :title="t('terminal.title')" />

    <!-- Where you are; tap it (or swipe from the left edge) for the workspaces and their terminals -->
    <button
      v-if="state?.unlocked"
      type="button"
      class="flex min-h-12 w-full items-center gap-2.5 border-b-2 border-ink bg-plate-2 px-3 text-left"
      :aria-expanded="drawer"
      @click="drawer = true"
    >
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true" class="shrink-0"><path d="M3 4h7v16H3ZM14 7h7M14 12h7M14 17h5" /></svg>
      <span class="min-w-0 flex-1 leading-tight">
        <span class="block truncate font-bold">{{ workspace?.label ?? t("terminal.choose") }}</span>
        <span v-if="pane" class="block truncate font-mono text-[0.78rem] text-ink-2">{{ pane.title }}<template v-if="pane.agent"> · {{ statusText(pane) }}</template></span>
      </span>
      <span class="shrink-0 text-[0.85rem] font-bold underline underline-offset-2">{{ t("terminal.change") }}</span>
    </button>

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
      <!-- The pane's screen: tap it and type, the keys go straight to the terminal -->
      <div class="relative min-h-0 flex-1">
        <pre
          ref="output"
          class="h-full overflow-auto whitespace-pre-wrap break-words bg-[#16181a] px-2 py-2 font-mono text-[0.78rem] leading-[1.35] text-[#e6e6e3]"
          :class="focused ? 'outline outline-2 -outline-offset-2 outline-[#4e9a06]' : ''"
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
        <button v-if="pane && !focused" type="button" class="absolute inset-x-0 bottom-0 bg-black/70 py-2.5 text-center text-[0.9rem] font-bold text-white" @click="startTyping">
          {{ t("terminal.tapToType") }}
        </button>
      </div>

      <!-- Extra keys, above the phone's keyboard -->
      <div class="border-t-2 border-ink bg-plate" style="padding-bottom: env(safe-area-inset-bottom)">
        <p v-if="error" role="alert" class="px-3 pt-1.5 text-[0.85rem] font-bold text-stop">{{ error }}</p>
        <div v-if="confirmBusy" class="flex flex-wrap items-center gap-2 px-2 pt-2 text-[0.9rem]" role="alert">
          <SignIcon sign="warn" :size="20" />
          <span class="min-w-0 flex-1 font-bold">{{ t("terminal.busy", { agent: pane?.agent ?? "" }) }}</span>
          <button class="btn btn-ink min-h-9 px-3 py-1" @click="allowTyping">{{ t("terminal.sendAnyway") }}</button>
          <button class="btn min-h-9 px-3 py-1" @click="confirmBusy = false">{{ t("terminal.cancel") }}</button>
        </div>
        <p v-else-if="pane?.status === 'blocked'" class="px-3 pt-1.5 text-[0.85rem] font-bold">{{ t("terminal.blocked") }}</p>
        <div class="flex gap-1 overflow-x-auto p-1.5" role="toolbar" :aria-label="t('terminal.keys')">
          <button
            v-for="m in (['ctrl', 'alt'] as const)"
            :key="m"
            type="button"
            class="min-h-10 shrink-0 border-2 border-ink px-2.5 font-mono text-[0.85rem] font-bold"
            :class="modifier === m ? 'bg-ink text-plate' : 'bg-white'"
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
            class="min-h-10 min-w-10 shrink-0 border-2 border-ink bg-white px-2 font-mono text-[0.85rem] font-bold active:bg-ink active:text-plate"
            @pointerdown.prevent
            @click="key(k.key)"
          >
            {{ k.label }}
          </button>
          <button type="button" class="min-h-10 shrink-0 border-2 border-ink bg-white px-2 text-[0.85rem] font-bold" @pointerdown.prevent @click="paste">{{ t("terminal.paste") }}</button>
        </div>
      </div>
    </template>

    <!-- ☰ Workspaces and their terminals -->
    <Transition name="drawer">
      <div v-if="drawer" class="fixed inset-0 z-30 flex" @keydown.esc="drawer = false">
        <nav class="flex h-full w-[85%] max-w-sm flex-col overflow-y-auto border-r-[3px] border-ink bg-plate" :aria-label="t('terminal.menu')" style="padding-top: env(safe-area-inset-top)">
          <div class="flex items-center justify-between border-b-2 border-ink px-3 py-2">
            <span class="sign text-[1.2rem]">{{ t("terminal.workspaces") }}</span>
            <button class="btn min-h-9 px-3 py-1 text-[0.85rem]" @click="lockNow">{{ t("terminal.lock") }}</button>
          </div>
          <section v-for="w in workspaces" :key="w.id" class="border-b-2 border-ink/20 px-2 py-2">
            <h3 class="px-1 pb-1 font-bold">{{ w.label }}</h3>
            <ul class="flex flex-col gap-1">
              <li v-for="p in w.panes" :key="p.id">
                <button
                  class="flex w-full flex-col items-start border-2 px-2 py-1.5 text-left"
                  :class="p.id === paneId ? 'border-ink bg-ink text-plate' : 'border-transparent hover:border-ink'"
                  :aria-current="p.id === paneId ? 'true' : undefined"
                  @click="choose(p.id)"
                >
                  <span class="w-full truncate font-mono text-[0.85rem]">{{ p.title }}</span>
                  <span class="w-full truncate text-[0.78rem] opacity-75">{{ statusText(p) }}</span>
                </button>
              </li>
            </ul>
            <button class="mt-1 px-1 text-[0.85rem] font-bold underline underline-offset-2" @click="newTerminal(w)">+ {{ t("terminal.new") }}</button>
          </section>
        </nav>
        <button class="flex-1 bg-black/40" :aria-label="t('terminal.closeMenu')" @click="drawer = false" />
      </div>
    </Transition>
  </div>
</template>

<style scoped>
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
