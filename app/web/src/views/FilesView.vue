<script setup lang="ts">
// A project's files from the phone: walk the folders, open a text file, change it with the phone's own cursor and
// keyboard, save. Opens with the terminal's passkey. The text lives only in this page's memory, while it is open.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { RouterLink, onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from "vue-router";
import TopBar from "../components/TopBar.vue";
import Icon from "../components/Icon.vue";
import TerminalGate from "../components/TerminalGate.vue";
import ConfirmDialog from "../components/ConfirmDialog.vue";
import { api, ApiError } from "../api.ts";
import type { TerminalState } from "../passkey.ts";
import { t, type Key } from "../i18n.ts";

interface Entry {
  name: string;
  dir: boolean;
  size?: number;
}
interface FileText {
  text: string;
  hash: string;
  readOnly?: boolean;
}

/** As the server's grant: without use, the text leaves the screen. */
const IDLE_MS = 20 * 60_000;

const props = defineProps<{ name: string }>();
const route = useRoute();
const router = useRouter();
const text1 = (v: unknown) => (typeof v === "string" ? v : "");
const dir = computed(() => text1(route.query.dir));
const file = computed(() => text1(route.query.file));
const isNew = computed(() => route.query.new === "1");
const page = computed(() => `/projects/${encodeURIComponent(props.name)}/files`);
const project = computed(() => `/projects/${encodeURIComponent(props.name)}`);
const fileName = computed(() => file.value.split("/").at(-1) ?? "");

const state = ref<TerminalState>();
const open = computed(() => !!state.value?.enabled && state.value.unlocked);
const error = ref("");
const loading = ref(false);

const call = <T,>(what: "list" | "read" | "write", body: object) => api.post<T>(`/files/${encodeURIComponent(props.name)}/${what}`, body);
const CODES = ["outside", "git", "missing", "exists", "folder", "big", "binary", "name"];
function fail(e: unknown) {
  if (e instanceof ApiError && e.status === 423) return lock();
  const code = e instanceof Error ? e.message : String(e);
  error.value = CODES.includes(code) ? t(`files.${code}` as Key) : t("error.generic", { message: code });
}
function lock() {
  if (state.value) state.value.unlocked = false;
}

// ── Folders ───────────────────────────────────────────────────────────────
const entries = ref<Entry[]>([]);
const more = ref(false);
const crumbs = computed(() => {
  const parts = dir.value.split("/").filter(Boolean);
  return parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join("/") }));
});
const within = (name: string) => (dir.value ? `${dir.value}/${name}` : name);
const linkTo = (entry: Entry) => ({ path: page.value, query: entry.dir ? { dir: within(entry.name) } : { ...(dir.value ? { dir: dir.value } : {}), file: within(entry.name) } });
const backToFolder = computed(() => (dir.value ? `${page.value}?dir=${encodeURIComponent(dir.value)}` : page.value));
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

const naming = ref(false);
const newName = ref("");
const nameField = ref<HTMLInputElement>();
async function askName() {
  naming.value = true;
  newName.value = "";
  await nextTick();
  nameField.value?.focus();
}
function create() {
  const name = newName.value.trim();
  if (!name) return;
  if (name.includes("/")) return void (error.value = t("files.name"));
  if (entries.value.some((e) => e.name === name)) return void (error.value = t("files.exists"));
  naming.value = false;
  void router.push({ path: page.value, query: { ...(dir.value ? { dir: dir.value } : {}), file: within(name), new: "1" } });
}

// ── The open file ─────────────────────────────────────────────────────────
const text = ref("");
/** What the PC has, as last read or saved; undefined while no file is open. */
const saved = ref<{ text: string; hash?: string; readOnly?: boolean }>();
const saving = ref(false);
const justSaved = ref(false);
/** The file changed (or went away) on the PC after it was opened here. */
const conflict = ref(false);
const editor = ref<HTMLTextAreaElement>();
const scroller = ref<HTMLElement>();
const lines = ref<HTMLElement>();
const digits = ref(2);
/** Brings the numbered copy up to date touching only the lines that changed: a file may have thousands. */
let shown: string[] = [];
function drawLines() {
  const box = lines.value;
  if (!box) return;
  if (!box.childElementCount) shown = [];
  const now = text.value.split("\n");
  let top = 0;
  while (top < now.length && top < shown.length && now[top] === shown[top]) top++;
  let end = 0;
  while (end < now.length - top && end < shown.length - top && now[now.length - 1 - end] === shown[shown.length - 1 - end]) end++;
  const old = shown.length - end;
  const fresh = now.length - end;
  const same = Math.min(old, fresh);
  for (let i = top; i < same; i++) box.children[i]!.textContent = now[i] || "\u200b";
  for (let i = old - 1; i >= same; i--) box.children[i]!.remove();
  if (fresh > same) {
    const added = document.createDocumentFragment();
    for (let i = same; i < fresh; i++) {
      const row = document.createElement("div");
      row.textContent = now[i] || "\u200b"; // an empty block would have no height
      added.append(row);
    }
    box.insertBefore(added, box.children[same] ?? null);
  }
  shown = now;
  digits.value = Math.max(2, String(now.length).length);
}
watch([text, lines], drawLines, { flush: "post" });
const dirty = computed(() => !!saved.value && !saved.value.readOnly && (text.value !== saved.value.text || saved.value.hash === undefined));
/** Whether leaving loses something: a new file with nothing written does not. */
const losing = computed(() => dirty.value && text.value !== saved.value?.text);

let turn = 0;
async function load() {
  const mine = ++turn;
  error.value = "";
  conflict.value = false;
  justSaved.value = false;
  saved.value = undefined;
  text.value = "";
  naming.value = false;
  if (!open.value) return;
  loading.value = true;
  try {
    if (!file.value) {
      const got = await call<{ entries: Entry[]; more: boolean }>("list", { path: dir.value });
      if (mine !== turn) return;
      entries.value = got.entries;
      more.value = got.more;
    } else if (isNew.value) {
      saved.value = { text: "" };
      await nextTick();
      editor.value?.focus();
    } else {
      const got = await call<FileText>("read", { path: file.value });
      if (mine !== turn) return;
      saved.value = got;
      text.value = got.text;
    }
  } catch (e) {
    if (mine === turn) fail(e);
  } finally {
    if (mine === turn) loading.value = false;
  }
}

async function save(over = false) {
  if (!saved.value || saving.value || (!dirty.value && !over)) return;
  saving.value = true;
  error.value = "";
  const sent = text.value;
  try {
    let base = saved.value.hash;
    if (over) {
      // Their choice, made seeing the warning: what the PC has now is what gets replaced.
      base = await call<FileText>("read", { path: file.value }).then(
        (f) => f.hash,
        (e: unknown) => {
          if (e instanceof ApiError && e.message === "missing") return undefined;
          throw e;
        },
      );
    }
    const { hash } = await call<{ hash: string }>("write", { path: file.value, text: sent, ...(base ? { base } : {}) });
    saved.value = { text: sent, hash };
    conflict.value = false;
    justSaved.value = true;
    if (isNew.value) {
      staying = true;
      await router.replace({ path: page.value, query: { ...(dir.value ? { dir: dir.value } : {}), file: file.value } });
      staying = false;
    }
  } catch (e) {
    if (e instanceof ApiError && (e.message === "changed" || (e.message === "missing" && saved.value.hash))) conflict.value = true;
    else fail(e);
  } finally {
    saving.value = false;
  }
}
function edit(e: Event) {
  text.value = (e.target as HTMLTextAreaElement).value;
  justSaved.value = false;
}

// ── Leaving with changes ──────────────────────────────────────────────────
/** The address changes but the file stays (a new file just saved). */
let staying = false;
const leaving = ref<(go: boolean) => void>();
const mayLeave = () => !losing.value || new Promise<boolean>((resolve) => (leaving.value = resolve));
function answer(go: boolean) {
  leaving.value?.(go);
  leaving.value = undefined;
}
onBeforeRouteLeave(mayLeave);
onBeforeRouteUpdate(() => staying || mayLeave());
const warnUnload = (e: BeforeUnloadEvent) => {
  if (losing.value) e.preventDefault();
};

watch(
  () => [props.name, dir.value, file.value],
  () => void load(),
);

// ── Lock ──────────────────────────────────────────────────────────────────
let lastUse = Date.now();
const used = () => (lastUse = Date.now());
async function unlocked() {
  used();
  state.value = await api.get<TerminalState>("/terminal/state");
  // Changes not saved yet are still here, only hidden meanwhile.
  if (!losing.value) await load();
}
function checkIdle() {
  if (!open.value || Date.now() - lastUse < IDLE_MS) return;
  lock();
  if (losing.value) return;
  saved.value = undefined;
  text.value = "";
}

// ── The editor above the phone's keyboard ─────────────────────────────────
const frame = ref<Record<string, string>>({ top: "0px", height: "100dvh" });
/** Where the finger put the cursor, from the editor's top: it stays in sight when the keyboard takes half the screen. */
let tapped = 0;
const noteTap = (e: PointerEvent) => (tapped = e.clientY - (scroller.value?.getBoundingClientRect().top ?? 0));
function fitViewport() {
  const vv = window.visualViewport;
  if (!vv) return;
  const before = scroller.value?.clientHeight ?? 0;
  frame.value = { top: `${vv.offsetTop}px`, height: `${vv.height}px` };
  void nextTick(() => {
    const el = scroller.value;
    if (!el || el.clientHeight >= before || document.activeElement !== editor.value || tapped < el.clientHeight - 40) return;
    const target = Math.round(el.clientHeight / 2);
    el.scrollTop += tapped - target;
    tapped = target;
  });
}

let idleTimer: ReturnType<typeof setInterval> | undefined;
onMounted(async () => {
  window.addEventListener("beforeunload", warnUnload);
  document.addEventListener("visibilitychange", checkIdle);
  window.visualViewport?.addEventListener("resize", fitViewport);
  window.visualViewport?.addEventListener("scroll", fitViewport);
  idleTimer = setInterval(checkIdle, 30_000);
  fitViewport();
  try {
    state.value = await api.get<TerminalState>("/terminal/state");
    await load();
  } catch (e) {
    fail(e);
  }
});
onBeforeUnmount(() => {
  window.removeEventListener("beforeunload", warnUnload);
  document.removeEventListener("visibilitychange", checkIdle);
  window.visualViewport?.removeEventListener("resize", fitViewport);
  window.visualViewport?.removeEventListener("scroll", fitViewport);
  clearInterval(idleTimer);
  text.value = "";
  saved.value = undefined;
});
</script>

<template>
  <!-- The editor: the whole visible screen, so Save and the text stay above the phone's keyboard -->
  <div v-if="open && file" class="fixed inset-x-0 z-10 flex flex-col bg-plate" :style="frame" @pointerdown="used" @keydown="used">
    <TopBar :back="backToFolder" :title="t('files.title')" :sub="`${name} / ${file}`" />
    <div class="flex items-center gap-2 border-b-2 border-ink px-2 py-1.5">
      <p class="min-w-0 flex-1 text-[0.88rem]" role="status">
        <template v-if="loading">{{ t("terminal.loading") }}</template>
        <template v-else-if="saved?.readOnly">{{ t("files.readOnly") }}</template>
        <template v-else-if="saving">{{ t("files.saving") }}</template>
        <span v-else-if="losing" class="font-bold">{{ t("files.unsaved") }}</span>
        <span v-else-if="justSaved" class="font-bold text-safe-ink">{{ t("files.saved") }}</span>
        <template v-else-if="isNew">{{ t("files.newHint") }}</template>
      </p>
      <button v-if="saved && !saved.readOnly" type="button" class="btn btn-ink min-h-11" :disabled="saving || !dirty || conflict" @pointerdown.prevent @click="save()">{{ t("files.save") }}</button>
    </div>
    <div v-if="conflict" role="alert" class="border-b-2 border-stop bg-white p-3 text-[0.92rem]">
      <p class="font-bold">{{ t("files.changed") }}</p>
      <p>{{ t("files.changedHint") }}</p>
      <div class="mt-2 flex flex-wrap gap-2">
        <button type="button" class="btn btn-ink min-h-11" :disabled="saving" @click="save(true)">{{ t("files.keepMine") }}</button>
        <button type="button" class="btn btn-line min-h-11" :disabled="saving" @click="load">{{ t("files.takeTheirs") }}</button>
      </div>
    </div>
    <p v-if="error" role="alert" class="border-b-2 border-stop bg-white p-3 font-bold">{{ error }}</p>
    <!-- The text sits over an invisible copy of itself, one block per line: the copy gives the height and the numbers,
         so a long line that wraps still has one number, and both scroll as one -->
    <div v-if="saved" ref="scroller" class="min-h-0 flex-1 overflow-y-auto bg-white">
      <div class="sheet relative min-h-full font-mono text-[1rem] leading-[1.5]" :style="{ '--gutter': `calc(${digits}ch + 1.1rem)` }">
        <div ref="lines" class="lines" aria-hidden="true" />
        <textarea
          ref="editor"
          :value="text"
          :readonly="saved.readOnly"
          class="absolute inset-0 block h-full w-full resize-none overflow-hidden border-0 bg-transparent text-ink outline-none"
          :aria-label="t('files.text', { file: fileName })"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="off"
          spellcheck="false"
          @input="edit"
          @pointerdown="noteTap"
          @keydown.ctrl.s.prevent="save()"
          @keydown.meta.s.prevent="save()"
        />
      </div>
    </div>
  </div>

  <template v-else>
    <TopBar :back="project" :title="t('files.title')" :sub="name" />
    <main class="mx-auto max-w-3xl px-3 pb-[calc(2rem+env(safe-area-inset-bottom))] pt-4 sm:px-4" @pointerdown="used">
      <p v-if="losing && !open" role="status" class="mb-3 font-bold">{{ t("files.keptWhileLocked") }}</p>
      <TerminalGate v-if="!open" :state="state" :title="t('files.locked')" :intro="t('files.sameLock')" @unlocked="unlocked" />
      <template v-else>
        <nav class="mb-3 flex flex-wrap items-center gap-x-1 font-mono text-[0.92rem]" :aria-label="t('files.path')">
          <RouterLink :to="page" class="inline-flex min-h-11 items-center font-bold underline">{{ name }}</RouterLink>
          <template v-for="crumb in crumbs" :key="crumb.path">
            <span aria-hidden="true">/</span>
            <RouterLink :to="{ path: page, query: { dir: crumb.path } }" class="inline-flex min-h-11 items-center underline [overflow-wrap:anywhere]">{{ crumb.name }}</RouterLink>
          </template>
        </nav>
        <button v-if="!naming" type="button" class="btn btn-line mb-3" @click="askName">{{ t("files.new") }}</button>
        <form v-else class="mb-3 flex flex-col gap-2 border-2 border-ink bg-white p-3" @submit.prevent="create">
          <label for="new-name" class="font-bold">{{ t("files.newName") }}</label>
          <input id="new-name" ref="nameField" v-model="newName" class="field font-mono" maxlength="200" placeholder=".env" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" />
          <div class="flex flex-wrap gap-2">
            <button type="submit" class="btn btn-ink" :disabled="!newName.trim()">{{ t("files.create") }}</button>
            <button type="button" class="btn btn-line" @click="(naming = false), (error = '')">{{ t("suggest.cancel") }}</button>
          </div>
        </form>
      </template>
      <p v-if="error" role="alert" class="mb-3 border-2 border-stop bg-white p-3">{{ error }}</p>
      <template v-if="open">
        <p v-if="loading" role="status" class="text-ink-2">{{ t("terminal.loading") }}</p>
        <p v-else-if="!entries.length && !error" class="text-ink-2">{{ t("files.empty") }}</p>
        <ul v-else-if="entries.length" class="border-2 border-ink bg-white">
          <li v-for="entry in entries" :key="entry.name" class="border-rule [&:not(:first-child)]:border-t">
            <RouterLink :to="linkTo(entry)" class="flex min-h-12 items-center gap-3 px-3 py-2 hover:bg-plate">
              <Icon :name="entry.dir ? 'folder' : 'file'" :size="20" />
              <span class="min-w-0 flex-1 font-mono text-[0.95rem] [overflow-wrap:anywhere]" :class="entry.dir ? 'font-bold' : ''">{{ entry.name }}</span>
              <Icon v-if="entry.dir" name="chevron" :size="18" />
              <span v-else class="shrink-0 text-[0.82rem] text-ink-2">{{ size(entry.size ?? 0) }}</span>
            </RouterLink>
          </li>
        </ul>
        <p v-if="more" class="mt-2 text-ink-2">{{ t("files.more") }}</p>
      </template>
    </main>
  </template>

  <ConfirmDialog v-if="leaving" :title="t('files.leave')" :text="t('files.leaveHint', { file: fileName })" :no="t('files.stay')" :yes="t('files.discard')" @no="answer(false)" @yes="answer(true)" />
</template>

<style scoped>
.sheet {
  /* The strip behind the numbers. */
  background: linear-gradient(var(--color-plate), var(--color-plate)) 0 0 / var(--gutter) 100% no-repeat;
}
.sheet > textarea,
.lines {
  padding: 0.5rem 0.75rem 0.5rem 0;
  font: inherit;
  letter-spacing: normal;
  tab-size: 4;
  white-space: pre-wrap;
  overflow-wrap: break-word;
}
.sheet > textarea {
  padding-left: calc(var(--gutter) + 0.5rem);
}
.lines {
  counter-reset: line;
  visibility: hidden;
}
.lines :deep(div) {
  position: relative;
  counter-increment: line;
  padding-left: calc(var(--gutter) + 0.5rem);
}
.lines :deep(div)::before {
  content: counter(line);
  visibility: visible;
  position: absolute;
  left: 0;
  width: var(--gutter);
  padding-right: 0.45rem;
  text-align: right;
  color: var(--color-ink-2);
}
</style>
