<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import TopBar from "../components/TopBar.vue";
import Icon from "../components/Icon.vue";
import ModelOptions from "../components/ModelOptions.vue";
import KitBadge from "../components/KitBadge.vue";
import SignIcon from "../components/SignIcon.vue";
import SessionPlate from "../components/SessionPlate.vue";
import AutopilotStart from "../components/AutopilotStart.vue";
import AutopilotRunView from "../components/AutopilotRun.vue";
import ConfirmDialog from "../components/ConfirmDialog.vue";
import ImagePick from "../components/ImagePick.vue";
import ImageTray from "../components/ImageTray.vue";
import { api } from "../api.ts";
import { clearDraft, draftOf, type Draft } from "../drafts.ts";
import { ago, t, type Key } from "../i18n.ts";
import { usePanel } from "../stores/panel.ts";
import { presetBody } from "../models.ts";
import { AGENTS, modelLabel, policy, type AutopilotRun, type Estimate, type FolderState, type KitPrs, type KitUpdateResult, type SessionInfo, type SyncResult, type Suggestion, type Ticket } from "../types.ts";

const props = defineProps<{ name: string }>();
const panel = usePanel();
const router = useRouter();
const route = useRoute();

const project = computed(() => panel.status.projects.find((p) => p.name === props.name));
const sessions = computed(() => panel.status.sessions.filter((s) => s.project === props.name).slice(0, 12));
const tickets = ref<Ticket[]>([]);
const ticketsLoaded = ref(false);
const ticketsError = ref("");
/** The question box: it keeps what is written when the user goes to another screen. */
const box = computed(() => draftOf(`project:${props.name}`));
const inBox = <K extends keyof Draft>(field: K) => computed<Draft[K]>({ get: () => box.value[field], set: (value) => void (box.value[field] = value) });
const question = inBox("text");
const pictures = computed(() => box.value.pictures);
/** A question for two models: who gives the second opinion ("" = the other company, as agflow suggests). */
const withSecond = inBox("withSecond");
const secondPreset = inBox("second");
/** The same for a ticket's plan, and what the user wants the second model to look at. */
const planSecond = ref(false);
const planSecondPreset = ref("");
const planFocus = ref("");
/** The question box has something to send. */
const canAsk = computed(() => !busy.value && !pictures.value.busy && (!!question.value.trim() || pictures.value.items.length > 0));
/** chat: read-only question; free: a normal conversation that may change files; coordinator: tickets, plans, workers. */
type Mode = Draft["mode"];
const mode = inBox("mode");
const MODES: { value: Mode; label: Key; hint: Key; action: Key }[] = [
  { value: "chat", label: "project.modeAsk", hint: "project.askHint", action: "project.ask" },
  { value: "free", label: "project.modeFree", hint: "project.freeHint", action: "project.talk" },
  { value: "coordinator", label: "project.modeCoordinate", hint: "project.coordinateHint", action: "project.coordinate" },
];
const current = computed(() => MODES.find((m) => m.value === mode.value) ?? MODES[0]!);
const folder = ref<FolderState>();
const folderOff = computed(() => !!folder.value && folder.value.branch !== folder.value.expected);
/** The sync started from here, while it runs, and what it answered (until the folder is read again). */
const syncing = ref(false);
const synced = ref<SyncResult>();
/** Whether the sync made here was a rebuild (a retry after a failed build). */
const rebuilt = ref(false);
const syncRunning = computed(() => syncing.value || !!folder.value?.sync?.running);
/** What to show about the last sync: the one just made here, or a failed one kept by the daemon. */
const syncShown = computed(() => {
  if (syncRunning.value) return undefined;
  const last = synced.value ?? folder.value?.sync?.last;
  return last && (synced.value || !last.ok || last.migrations || last.migrated) ? last : undefined;
});
/** After the code came in, a failed install, build or site is retried as a rebuild. */
const syncRebuild = computed(() => ["install", "build", "site"].includes(syncShown.value?.stop ?? ""));
const showFolder = computed(() => !!folder.value && (folderOff.value || !!folder.value.changed || !!folder.value.behind || syncRunning.value || !!syncShown.value));

/** Asking before running migrations that delete data. */
const confirmingLoss = ref(false);

async function syncFolder(rebuild = false, allowLoss = false) {
  confirmingLoss.value = false;
  syncing.value = true;
  synced.value = undefined;
  rebuilt.value = rebuild;
  try {
    synced.value = await api.post<SyncResult>(`/projects/${encodeURIComponent(props.name)}/sync`, { ...(rebuild ? { rebuild } : {}), ...(allowLoss ? { allowLoss } : {}) });
  } catch (e) {
    synced.value = { ok: false, stop: "kit", pulled: 0, detail: e instanceof Error ? e.message : String(e) };
  } finally {
    syncing.value = false;
  }
  await loadFolder();
}
const preset = inBox("model");
const busy = ref(false);
const error = ref("");
/** The session the error says is in the way: it can be opened from there. */
const inTheWay = computed(() => /\bsession ([0-9a-f]{8}) .*close it first/.exec(error.value)?.[1]);
/** The ticket whose Plan or Run was tapped: it shows who would do it, and asks to confirm. */
const opening = ref<{ ticket: number; role: "planner" | "worker" }>();
/** The model picked in that confirmation; "" keeps the balancer's suggestion. */
const ticketPreset = ref("");
/** Run: the user looks at the PR before the merge; starts from the setting and the ticket's areas. */
const userReview = ref(false);
/** Double-tap confirmation for "Actualizar kit". */
const armingKit = ref(false);
const updatingKit = ref(false);
const kitResult = ref<KitUpdateResult>();
/** The kit PRs still open on the host, so they stay in sight after a reload. */
const kitPrs = ref<KitPrs>({ updating: false, prs: [] });
/** The one just opened from here has its own card. */
const kitPrsShown = computed(() => kitPrs.value.prs.filter((p) => p.url !== kitResult.value?.url));
const kitBusy = computed(() => updatingKit.value || kitPrs.value.updating);
/** The latest kit's PR is already open: updating again would add nothing. */
const kitPrWaits = computed(() => kitPrs.value.prs.some((p) => p.version === panel.status.kitLatest));
/** The PR the user is asked about before closing it. */
const closingPr = ref<KitPrs["prs"][number]>();
const closeBusy = ref(false);
async function loadKitPrs() {
  const name = props.name;
  try {
    const got = await api.get<KitPrs>(`/projects/${encodeURIComponent(name)}/kit-prs`);
    if (name === props.name) kitPrs.value = got;
  } catch {
    // The host did not answer: what was shown stays.
  }
}
async function closeKitPr() {
  if (!closingPr.value) return;
  const name = props.name;
  closeBusy.value = true;
  try {
    const got = await api.post<KitPrs>(`/projects/${encodeURIComponent(name)}/kit-prs/close`, { url: closingPr.value.url });
    if (name === props.name) kitPrs.value = got;
  } catch (e) {
    error.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    closeBusy.value = false;
    closingPr.value = undefined;
  }
}
const projectKitInfo = computed(() => panel.kitProject(props.name));

async function loadTickets() {
  ticketsError.value = "";
  try {
    tickets.value = await api.get<Ticket[]>(`/projects/${encodeURIComponent(props.name)}/tickets`);
  } catch (e) {
    ticketsError.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    ticketsLoaded.value = true;
  }
}
/** Asking GitHub now whether there is something to sync (the button next to when it was last asked). */
const checking = ref(false);
/** Moves on with the page's timer, so "hace 3 min" does not stay still. */
const tick = ref(0);
const checkText = computed(() => {
  void tick.value;
  const state = folder.value;
  if (!state) return "";
  if (state.checkFailed) return state.checkedAt ? t("project.checkFailed", { when: ago(state.checkedAt) }) : t("project.checkFailedNever");
  return state.checkedAt ? t(state.behind ? "project.checked" : "project.checkedNone", { when: ago(state.checkedAt) }) : "";
});
async function checkFolder() {
  const name = props.name;
  checking.value = true;
  // What the last sync said is old news once the user asks again.
  synced.value = undefined;
  void loadKitPrs();
  try {
    const state = await api.get<FolderState>(`/projects/${encodeURIComponent(name)}/folder?check=1`);
    if (name === props.name) folder.value = state;
  } catch {
    if (name === props.name && folder.value) folder.value = { ...folder.value, checkFailed: true };
  } finally {
    checking.value = false;
  }
}
async function loadFolder() {
  try {
    folder.value = await api.get<FolderState>(`/projects/${encodeURIComponent(props.name)}/folder`);
  } catch {
    folder.value = undefined;
  }
}
/** The project's autopilot run (running, paused, or done with screens to look at), refreshed while it lives. */
const pilot = ref<AutopilotRun | null>(null);
/** Picking tickets for a new run, and the tickets picked. */
const picking = ref(false);
const picked = ref<number[]>([]);
const startingPilot = ref(false);
let pilotTimer: ReturnType<typeof setInterval> | undefined;

async function loadPilot() {
  try {
    const before = pilot.value?.items.filter((i) => i.state === "merged").length;
    pilot.value = await api.get<AutopilotRun | null>(`/projects/${encodeURIComponent(props.name)}/autopilot`);
    // A ticket the run merged leaves the board's available list.
    if (pilot.value && pilot.value.items.filter((i) => i.state === "merged").length !== before) void loadTickets();
  } catch {
    // The run shows again on the next refresh.
  }
}
const pilotLive = computed(() => pilot.value?.state === "running" || pilot.value?.state === "paused");
const inPilot = (ticket: number) => pilotLive.value && !!pilot.value?.items.some((i) => i.ticket === ticket && i.state !== "merged");

function togglePick(ticket: number) {
  picked.value = picked.value.includes(ticket) ? picked.value.filter((n) => n !== ticket) : [...picked.value, ticket];
}
function stopPicking() {
  picking.value = false;
  startingPilot.value = false;
  picked.value = [];
}
function pilotStarted(run: AutopilotRun) {
  pilot.value = run;
  stopPicking();
  void loadTickets();
}

onUnmounted(() => clearInterval(pilotTimer));

onMounted(async () => {
  pilotTimer = setInterval(() => {
    tick.value++;
    if (pilotLive.value || picking.value || pilot.value) void loadPilot();
    // A sync the autopilot started: follow it until it ends.
    if (folder.value?.sync?.running && !syncing.value) void loadFolder();
    // The same for a kit update that was running when the page was opened.
    if (kitPrs.value.updating && !updatingKit.value) void loadKitPrs().then(() => panel.refreshKit());
  }, 5000);
  await Promise.all([loadTickets(), loadFolder(), panel.refreshKit(), loadPilot(), loadKitPrs()]);
  // ?run=<n> (from a planner whose plan is ready) or ?plan=<n> (from a coordinator that created it): open that
  // ticket's confirmation, where the user picks the model.
  const next = Number(route.query.run ?? route.query.plan);
  if (next && tickets.value.some((tk) => tk.number === next)) {
    open(next, route.query.run ? "worker" : "planner");
    await nextTick();
    document.getElementById(`ticket-${next}`)?.scrollIntoView({ block: "start" });
  }
});
watch(() => props.name, () => {
  armingKit.value = false;
  kitResult.value = undefined;
  synced.value = undefined;
  kitPrs.value = { updating: false, prs: [] };
  closingPr.value = undefined;
  void Promise.all([loadTickets(), loadFolder(), panel.refreshKit(), loadKitPrs()]);
});

async function start(role: Mode | "planner" | "worker", ticket?: number) {
  busy.value = true;
  error.value = "";
  const sent = box.value;
  try {
    // A conversation already open on the main folder takes the new message instead of a second session;
    // asking for changes in an open read-only chat lets it make changes first, keeping its context.
    const talking = policy(role).conversation;
    const live = (s: SessionInfo) => s.project === props.name && !s.ticket && !s.helps && (s.state === "idle" || s.state === "running");
    const second = role === "chat" && withSecond.value;
    // Two models start a conversation of their own.
    const open = !talking || second
      ? undefined
      : policy(role).launchesSessions
        ? panel.status.sessions.find((s) => live(s) && policy(s.role).launchesSessions)
        : panel.status.sessions.find((s) => live(s) && policy(s.role).conversation && !policy(s.role).launchesSessions);
    if (open) {
      if (policy(open.role).allowChangesAs === role) await api.post(`/sessions/${open.id}/allow-changes`);
      await api.post(`/sessions/${open.id}/prompt`, { text: sent.text, ...sent.pictures.body() });
      clearDraft(sent);
      return void router.push(`/sessions/${open.id}`);
    }
    const info = await api.post<SessionInfo>("/sessions", {
      project: props.name,
      role,
      ...(ticket ? { ticket } : {}),
      ...(talking ? { prompt: sent.text, ...sent.pictures.body() } : {}),
      ...(second ? { second: presetBody(secondPreset.value) } : {}),
      ...(role === "planner" && planSecond.value ? { second: presetBody(planSecondPreset.value), focus: planFocus.value } : {}),
      ...presetBody(ticket ? ticketPreset.value : preset.value),
      ...(role === "worker" && ticket ? { userReview: userReview.value } : {}),
    });
    if (talking) clearDraft(sent);
    await panel.refresh();
    await router.push(`/sessions/${info.id}`);
  } catch (e) {
    error.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    busy.value = false;
    opening.value = undefined;
  }
}

/** The balancer's suggestion per ticket: who plans and who builds, from the estimate and the quota left. */
interface TicketSuggestion {
  estimate?: Estimate;
  userReview?: boolean;
  planner: Suggestion | null;
  worker: Suggestion | null;
}
const suggestions = ref<Record<number, TicketSuggestion | "loading" | { error: string }>>({});
async function loadSuggestion(ticket: number) {
  suggestions.value[ticket] = "loading";
  try {
    const got = await api.get<TicketSuggestion>(`/projects/${encodeURIComponent(props.name)}/tickets/${ticket}/suggest`);
    suggestions.value[ticket] = got;
    if (opening.value?.ticket === ticket) userReview.value = !!got.userReview;
  } catch (e) {
    suggestions.value[ticket] = { error: e instanceof Error ? e.message : String(e) };
  }
}

/** Plan or Run, first tap: show who would do it, with a model picker, before anything starts. */
function open(ticket: number, role: "planner" | "worker") {
  if (opening.value?.ticket === ticket && opening.value.role === role) return void (opening.value = undefined);
  opening.value = { ticket, role };
  ticketPreset.value = "";
  planSecond.value = false;
  planSecondPreset.value = "";
  planFocus.value = "";
  // Reloaded each time: the quota may have moved since the last look.
  void loadSuggestion(ticket);
}
const suggestionOf = (ticket: number): TicketSuggestion | undefined => {
  const s = suggestions.value[ticket];
  return s && s !== "loading" && !("error" in s) ? s : undefined;
};
/** "Antigravity · Hydrogen", "Claude Code · Sonnet (high)". */
const who = (s: Suggestion) => `${AGENTS[s.choice.agent].label} · ${modelLabel(s.choice.model)}${s.choice.effort ? ` (${s.choice.effort})` : ""}`;
/** "Gemini 52 % · Agy·Claude 100 % · Claude Code 43 %". */
const quotaLine = (s: Suggestion) =>
  s.pools.map((p) => `${t(`poolShort.${p.pool}` as Key)} ${p.available === undefined ? "?" : `${Math.round(p.available * 100)} %`}`).join(" · ");

/** "https://github.com/o/r/pull/63" → "63". */
const prNumber = (url: string) => /\/pull\/(\d+)/.exec(url)?.[1] ?? "";

async function updateKit() {
  if (!armingKit.value) return void (armingKit.value = true);
  armingKit.value = false;
  updatingKit.value = true;
  kitResult.value = undefined;
  try {
    kitResult.value = await api.post<KitUpdateResult>(`/projects/${encodeURIComponent(props.name)}/kit-update`);
    await Promise.all([panel.refresh(), panel.refreshKit(), loadKitPrs()]);
  } catch (e) {
    kitResult.value = { project: props.name, status: "error", message: e instanceof Error ? e.message : String(e) };
  } finally {
    updatingKit.value = false;
  }
}
</script>

<template>
  <TopBar back="/" :title="name" :sub="project ? `${project.board}${project.stack ? ` · ${project.stack}` : ''}` : undefined" />
  <main class="mx-auto max-w-6xl px-3 pb-[calc(2rem+env(safe-area-inset-bottom))] pt-4 sm:px-4">
    <p v-if="panel.loaded && !project" class="flex items-center gap-2 border-2 border-stop bg-white p-3"><SignIcon sign="stop" :size="24" /> {{ t("project.notFound") }}</p>
    <template v-else>
      <div v-if="project" class="mb-4">
        <div class="flex flex-wrap items-start justify-between gap-2">
          <!-- On a phone the project's details take the whole width and the buttons go below. -->
          <div class="min-w-0 basis-full sm:flex-1 sm:basis-0">
            <p class="truncate font-mono text-[0.8rem] text-ink-2">{{ project.path }}</p>
            <KitBadge
              :version="project.kitVersion"
              :latest="panel.status.kitLatest"
              :layout="projectKitInfo?.layout"
              :min="projectKitInfo?.min"
              :needs-update="projectKitInfo?.needsUpdate"
              :installed="panel.status.kitInstalled"
              long
            />
            <details v-if="projectKitInfo?.needsUpdate && projectKitInfo.changes?.length" class="mt-1 text-[0.85rem]">
              <summary class="cursor-pointer font-bold underline">{{ t("kit.changesTitle", { n: projectKitInfo.changes.length }) }}</summary>
              <ul class="mt-1 font-mono text-[0.78rem] [overflow-wrap:anywhere]">
                <li v-for="change in projectKitInfo.changes" :key="change">{{ change }}</li>
              </ul>
            </details>
          </div>
          <RouterLink :to="`/projects/${encodeURIComponent(name)}/files`" class="btn btn-line grow sm:grow-0"><Icon name="folder" /> {{ t("files.title") }}</RouterLink>
          <button
            v-if="(projectKitInfo?.needsUpdate && !kitPrWaits) || armingKit || kitBusy"
            type="button"
            class="btn grow sm:grow-0"
            :class="armingKit ? 'bg-safe-ink text-white border-safe-ink' : 'btn-line'"
            :disabled="kitBusy"
            @click="updateKit"
            @blur="armingKit = false"
          >
            {{ kitBusy ? t("kit.updating") : armingKit ? t("kit.updateConfirm") : t("kit.update") }}
          </button>
        </div>
        <p v-if="kitBusy" role="status" class="mt-2 border-2 border-ink bg-white px-3 py-2 text-[0.88rem]">{{ t("kit.updatingHow") }}</p>
        <div v-for="pr in kitPrsShown" :key="pr.url" class="mt-2 flex items-start gap-2 border-2 border-ink bg-white px-3 py-2 text-[0.88rem]">
          <SignIcon :sign="!pr.old && pr.ci === 'fail' ? 'stop' : 'warn'" :size="20" class="mt-0.5 shrink-0" />
          <div class="min-w-0 flex-1">
            <a :href="pr.url" target="_blank" rel="noopener" class="font-bold underline">{{ t("kit.prOf", { n: prNumber(pr.url), v: pr.version }) }}</a>
            <p class="mt-0.5">{{ pr.old ? t("kit.prOld") : `${t(`kit.prCi.${pr.ci}`)} ${t("kit.afterMerge")}` }}</p>
            <button type="button" class="btn btn-line mt-2" @click="closingPr = pr">{{ t("kit.prClose") }}</button>
          </div>
        </div>
        <ConfirmDialog
          v-if="closingPr"
          :title="t('kit.prCloseTitle', { n: prNumber(closingPr.url) })"
          :text="t(closingPr.old ? 'kit.prCloseOld' : 'kit.prCloseText', { v: closingPr.version })"
          :no="t('project.syncLossNo')"
          :yes="t('kit.prCloseYes')"
          :busy="closeBusy"
          @no="closingPr = undefined"
          @yes="closeKitPr"
        />
        <div v-if="kitResult" role="status" class="mt-2 flex items-start gap-2 border-2 bg-white px-3 py-2 text-[0.88rem] [overflow-wrap:anywhere]" :class="kitResult.status === 'error' ? 'border-stop' : 'border-ink'">
          <SignIcon :sign="kitResult.status === 'error' ? 'stop' : 'ok'" :size="20" class="mt-0.5 shrink-0" />
          <span v-if="kitResult.status === 'up-to-date'">{{ t("kit.updatedUpToDate") }}</span>
          <div v-else-if="kitResult.status === 'pr'" class="min-w-0 flex-1">
            <a v-if="kitResult.url" :href="kitResult.url" target="_blank" rel="noopener" class="font-bold underline">{{ t("kit.prOpened", { n: prNumber(kitResult.url) }) }}</a>
            <span v-else class="font-bold">{{ t("kit.updatedPr") }}</span>
            <p class="mt-0.5">{{ kitResult.merge === "auto" ? t("kit.mergeAuto") : t("kit.mergeManual") }} {{ t("kit.afterMerge") }}</p>
            <details v-if="kitResult.files?.length" class="mt-1">
              <summary class="cursor-pointer underline">{{ t("kit.prFiles", { n: kitResult.files.length }) }}</summary>
              <ul class="mt-1 font-mono text-[0.78rem]">
                <li v-for="file in kitResult.files" :key="file">{{ file }}</li>
              </ul>
            </details>
          </div>
          <span v-else class="min-w-0 flex-1">{{ t("error.generic", { message: kitResult.message ?? "error" }) }}</span>
        </div>
      </div>

      <div v-if="error" role="alert" class="mb-4 flex items-start gap-2.5 border-2 border-stop bg-white p-3">
        <SignIcon sign="stop" :size="24" /> <div class="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <p>{{ error }}</p>
          <template v-if="inTheWay">
            <RouterLink :to="`/sessions/${inTheWay}`" class="btn btn-line mt-2">{{ t("project.openSession", { id: inTheWay }) }}</RouterLink>
            <p v-if="question.trim() || pictures.items.length" class="mt-1 text-[0.88rem] text-ink-2">{{ t("project.draftKept") }}</p>
          </template>
        </div>
      </div>

      <div class="lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-6">
        <div>
          <div v-if="folder && showFolder" role="status" class="mb-3 flex items-start gap-2.5 border-2 bg-white p-3 text-[0.9rem]" :class="syncShown && !syncShown.ok ? 'border-stop' : 'border-ink'">
            <SignIcon :sign="syncShown?.ok ? 'ok' : syncShown ? 'stop' : 'warn'" :size="24" />
            <span class="min-w-0 flex-1">
              <span v-if="folderOff" class="block">{{ t("project.folderOff", { branch: folder.branch, expected: folder.expected }) }}</span>
              <span v-if="folder.changed" class="block">{{ t("project.folderDirty", { n: folder.changed }) }}</span>
              <span v-if="folder.behind && !syncRunning" class="block">{{ t("project.folderBehind", { n: folder.behind, expected: folder.expected }) }}</span>
              <span v-if="syncRunning" class="block font-bold">{{ t("project.syncing", { expected: folder.expected }) }}</span>
              <template v-else-if="syncShown">
                <span v-if="syncShown.ok" class="block font-bold">{{ syncShown.pulled ? t("project.synced", { n: syncShown.pulled }) : rebuilt && synced ? t("project.rebuilt") : t("project.syncedNone") }}</span>
                <span v-else class="block font-bold">{{
                  t(`project.syncStop.${syncShown.stop ?? "kit"}` as Key, {
                    branch: syncShown.branch ?? folder.branch,
                    expected: syncShown.expected ?? folder.expected,
                    files: (syncShown.files ?? []).join(", "),
                  })
                }}</span>
                <ul v-if="syncShown.stop === 'data'" class="mt-1 font-mono text-[0.78rem] [overflow-wrap:anywhere]">
                  <li v-for="file in syncShown.files" :key="file">{{ file }}</li>
                </ul>
                <span v-if="syncShown.migrated" class="block">{{ t("project.syncMigrated", { n: syncShown.migrated }) }}</span>
                <span v-if="syncShown.migrations" class="block">{{ t("project.syncMigrations", { n: syncShown.migrations }) }}</span>
                <a v-if="syncShown.site" :href="syncShown.site" target="_blank" rel="noopener" class="block font-bold underline">{{ t("project.developSite") }}</a>
                <details v-if="syncShown.detail" class="mt-1">
                  <summary class="cursor-pointer">{{ t("project.syncDetail") }}</summary>
                  <pre class="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words bg-plate p-2 text-[0.78rem]">{{ syncShown.detail }}</pre>
                </details>
              </template>
              <span v-if="(folder.behind || (syncShown && !syncShown.ok)) && !syncRunning" class="mt-2 flex flex-wrap gap-2">
                <button v-if="syncShown?.stop === 'data'" type="button" class="btn btn-line" @click="confirmingLoss = true">{{ t("project.syncLoss") }}</button>
                <button v-else type="button" class="btn btn-ink" @click="syncFolder(syncRebuild)">
                  <Icon name="sync" /> {{ syncShown && !syncShown.ok ? t("project.syncRetry") : t("project.sync") }}
                </button>
              </span>
            </span>
          </div>
          <div v-if="folder && !folderOff && !syncRunning" class="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-[0.88rem] text-ink-2">
            <span role="status" class="min-w-0 flex-1 basis-40">{{ checking ? t("project.checking") : checkText }}</span>
            <button type="button" class="btn btn-line" :disabled="checking" @click="checkFolder"><Icon name="sync" /> {{ t("project.check") }}</button>
          </div>
          <form class="mb-6 border-2 border-ink bg-white" @submit.prevent="canAsk && start(mode)">
            <label for="question" class="sign block px-3 pt-3 text-[1.35rem]">{{ t(current.action) }}</label>
            <div class="grid grid-cols-3 px-3 pb-2 pt-1" role="radiogroup" :aria-label="t('project.ask')">
              <button
                v-for="m in MODES"
                :key="m.value"
                type="button"
                role="radio"
                :aria-checked="mode === m.value"
                class="min-h-11 border-2 border-ink px-1.5 text-[0.88rem] font-bold leading-tight [&:not(:last-child)]:border-r-0"
                :class="mode === m.value ? 'bg-ink text-plate' : 'bg-white text-ink'"
                @click="mode = m.value"
              >
                {{ t(m.label) }}
              </button>
            </div>
            <p class="px-3 pb-2 text-[0.88rem] text-ink-2">{{ t(current.hint) }}</p>
            <textarea id="question" v-model="question" rows="3" class="block w-full resize-y border-y-2 border-ink bg-white px-3 py-2 text-[1rem] focus-visible:outline-offset-[-3px]" @paste="pictures.paste($event)" @keydown.enter.ctrl.prevent="canAsk && start(mode)" @keydown.enter.meta.prevent="canAsk && start(mode)" />
            <ImageTray :draft="pictures" :sending="busy" class="px-2 pt-2" />
            <div v-if="mode === 'chat'" class="px-2 pt-2">
              <label class="flex min-h-11 items-center gap-2.5 px-1 font-bold"><input v-model="withSecond" type="checkbox" class="size-5 accent-ink" /> {{ t("duet.ask") }}</label>
              <p v-if="withSecond" class="px-1 text-[0.88rem] text-ink-2">{{ t("duet.askHint") }}</p>
            </div>
            <div class="flex flex-wrap items-center gap-2 p-2">
              <ImagePick :draft="pictures" />
              <label for="model" class="sr-only">{{ t("project.model") }}</label>
              <select id="model" v-model="preset" class="field min-h-11 w-auto flex-1 py-1.5 text-[0.92rem]">
                <option value="">{{ `${withSecond && mode === "chat" ? t("duet.first") : t("project.model")}: ${t("project.modelDefault")}` }}</option>
                <ModelOptions />
              </select>
              <template v-if="withSecond && mode === 'chat'">
                <label for="second-model" class="sr-only">{{ t("duet.second") }}</label>
                <select id="second-model" v-model="secondPreset" class="field min-h-11 basis-full py-1.5 text-[0.92rem]">
                  <option value="">{{ `${t("duet.second")}: ${t("duet.suggested")}` }}</option>
                  <ModelOptions />
                </select>
              </template>
              <button type="submit" class="btn btn-ink" :disabled="!canAsk"><Icon name="chat" /> {{ t(current.action) }}</button>
            </div>
          </form>

          <section class="mb-6" aria-labelledby="tickets-h">
            <AutopilotRunView v-if="pilot" :run="pilot" :branch="folder?.expected" :site="folder?.site" @changed="pilot = $event; loadTickets()" />
            <div class="mb-2 flex flex-wrap items-end justify-between gap-2">
              <h2 id="tickets-h" class="sign text-[1.5rem]">{{ t("project.tickets") }}</h2>
              <button
                v-if="!pilotLive && tickets.length"
                type="button"
                class="btn"
                :class="picking ? 'btn-ink' : 'btn-line'"
                :aria-pressed="picking"
                @click="picking ? stopPicking() : (picking = true)"
              >
                {{ picking ? t("pilot.pickCancel") : t("pilot.pick") }}
              </button>
            </div>
            <p v-if="picking" class="mb-2 text-[0.9rem] text-ink-2">{{ t("pilot.pickHint") }}</p>
            <AutopilotStart
              v-if="startingPilot && picked.length"
              class="mb-3"
              :project="name"
              :picked="picked"
              @started="pilotStarted"
              @cancel="startingPilot = false"
              @include="picked = [...picked, $event]"
            />
            <p v-if="ticketsError" class="border-2 border-stop bg-white p-3">{{ ticketsError }}</p>
            <ul v-else-if="tickets.length" class="flex flex-col gap-2">
              <li v-for="ticket in tickets" :id="`ticket-${ticket.number}`" :key="ticket.number" class="scroll-mt-20 border-[3px] border-ink bg-plate">
                <label v-if="picking" class="flex min-h-11 cursor-pointer gap-3 px-3 py-2.5">
                  <input type="checkbox" class="mt-1 size-5 shrink-0 accent-ink" :checked="picked.includes(ticket.number)" @change="togglePick(ticket.number)" />
                  <span class="sign text-[1.3rem]">#{{ ticket.number }}</span>
                  <span class="min-w-0 flex-1 pt-0.5 font-bold leading-snug">{{ ticket.title }}</span>
                </label>
                <RouterLink v-else :to="`/projects/${encodeURIComponent(name)}/tickets/${ticket.number}`" class="flex gap-3 px-3 pt-2.5">
                  <span class="sign text-[1.3rem]">#{{ ticket.number }}</span>
                  <span class="min-w-0 flex-1 pt-0.5 font-bold leading-snug underline decoration-1 underline-offset-4">{{ ticket.title }}</span>
                </RouterLink>
                <p v-if="inPilot(ticket.number)" class="flex items-center gap-1.5 px-3 pb-2.5 pt-1 text-[0.86rem] font-bold">
                  <SignIcon sign="safe" :size="16" /> {{ t("pilot.inRun") }}
                </p>
                <p v-if="ticket.planned" class="flex items-center gap-1.5 px-3 pt-1 text-[0.86rem] font-bold">
                  <SignIcon sign="ok" :size="16" /> {{ ticket.planned.size ? t("ticket.plannedSize", { size: ticket.planned.size }) : t("ticket.planned") }}
                </p>
                <div v-if="!picking && !inPilot(ticket.number)" class="grid grid-cols-2 gap-2 p-2">
                  <button
                    class="btn"
                    :class="opening?.ticket === ticket.number && opening.role === 'planner' ? 'btn-ink' : 'btn-line'"
                    :aria-expanded="opening?.ticket === ticket.number && opening.role === 'planner'"
                    :disabled="busy"
                    @click="open(ticket.number, 'planner')"
                  >
                    <Icon name="plan" /> {{ t(ticket.planned ? "project.replan" : "project.plan") }}
                  </button>
                  <button
                    class="btn"
                    :class="opening?.ticket === ticket.number && opening.role === 'worker' ? 'btn-ink' : 'btn-line'"
                    :aria-expanded="opening?.ticket === ticket.number && opening.role === 'worker'"
                    :disabled="busy"
                    @click="open(ticket.number, 'worker')"
                  >
                    <Icon name="run" /> {{ t("project.run") }}
                  </button>
                </div>
                <div v-if="opening?.ticket === ticket.number" class="border-t-2 border-ink bg-white p-3 text-[0.9rem]">
                  <p v-if="suggestions[ticket.number] === 'loading'" role="status" class="text-ink-2">{{ t("suggest.loading") }}</p>
                  <p v-else-if="suggestions[ticket.number] && 'error' in (suggestions[ticket.number] as object)" class="text-stop">
                    {{ (suggestions[ticket.number] as { error: string }).error }}
                  </p>
                  <template v-else-if="suggestionOf(ticket.number)">
                    <template v-for="s in [opening.role === 'planner' ? suggestionOf(ticket.number)!.planner : suggestionOf(ticket.number)!.worker]" :key="opening.role">
                      <label :for="`pick-${ticket.number}`" class="block font-bold">{{ t(opening.role === "planner" ? "suggest.plan" : "suggest.work") }}</label>
                      <select :id="`pick-${ticket.number}`" v-model="ticketPreset" class="field mt-1 min-h-11 w-full py-1.5 text-[0.92rem]">
                        <option value="" :disabled="!s">{{ s ? t("suggest.suggested", { who: who(s) }) : t("suggest.none") }}</option>
                        <ModelOptions />
                      </select>
                      <p v-if="s" class="mt-1 text-[0.82rem] text-ink-2">{{ t("suggest.quota", { pools: quotaLine(s) }) }}</p>
                    </template>
                    <p v-if="opening.role === 'planner' && ticket.planned" class="mt-2 flex items-start gap-2 border-2 border-ink bg-plate p-2">
                      <SignIcon sign="warn" :size="20" class="mt-0.5 shrink-0" /> <span>{{ t("suggest.replanHint") }}</span>
                    </p>
                    <p v-else-if="opening.role === 'planner'" class="mt-2">{{ t("suggest.planHint") }}</p>
                    <p v-else-if="!suggestionOf(ticket.number)!.estimate" class="mt-2 flex items-start gap-2 border-2 border-ink bg-plate p-2">
                      <SignIcon sign="warn" :size="20" class="mt-0.5 shrink-0" /> <span>{{ t("suggest.noPlan") }}</span>
                    </p>
                    <template v-if="opening.role === 'planner'">
                      <label class="mt-3 flex min-h-11 cursor-pointer items-start gap-3">
                        <input v-model="planSecond" type="checkbox" class="mt-1 size-5 shrink-0 accent-ink" />
                        <span>
                          <span class="block font-bold">{{ t("duet.ask") }}</span>
                          <span class="block text-[0.82rem] text-ink-2">{{ t("duet.planHint") }}</span>
                        </span>
                      </label>
                      <template v-if="planSecond">
                        <label :for="`second-${ticket.number}`" class="mt-2 block font-bold">{{ t("duet.planWho") }}</label>
                        <select :id="`second-${ticket.number}`" v-model="planSecondPreset" class="field mt-1 min-h-11 w-full py-1.5 text-[0.92rem]">
                          <option value="">{{ t("duet.planSuggested") }}</option>
                          <ModelOptions />
                        </select>
                        <label :for="`focus-${ticket.number}`" class="mt-2 block font-bold">{{ t("duet.focus") }}</label>
                        <input :id="`focus-${ticket.number}`" v-model="planFocus" type="text" maxlength="500" class="field mt-1" />
                      </template>
                    </template>
                    <label v-if="opening.role === 'worker'" class="mt-3 flex min-h-11 cursor-pointer items-start gap-3">
                      <input v-model="userReview" type="checkbox" class="mt-1 size-5 shrink-0 accent-ink" />
                      <span>
                        <span class="block font-bold">{{ t("suggest.userReview") }}</span>
                        <span class="block text-[0.82rem] text-ink-2">{{ t("suggest.userReviewHint") }}</span>
                      </span>
                    </label>
                  </template>
                  <div class="mt-3 grid grid-cols-2 gap-2">
                    <button class="btn btn-line" type="button" :disabled="busy" @click="opening = undefined">{{ t("suggest.cancel") }}</button>
                    <button
                      class="btn bg-safe-ink text-white border-safe-ink"
                      type="button"
                      :disabled="busy || suggestions[ticket.number] === 'loading' || (!ticketPreset && !(opening.role === 'planner' ? suggestionOf(ticket.number)?.planner : suggestionOf(ticket.number)?.worker))"
                      @click="start(opening.role, ticket.number)"
                    >
                      {{ t(opening.role === "planner" ? "suggest.confirmPlan" : "suggest.confirmRun", { n: ticket.number }) }}
                    </button>
                  </div>
                </div>
              </li>
            </ul>
            <div
              v-if="picking && !startingPilot"
              class="sticky bottom-0 z-10 mt-3 flex items-center gap-3 border-[3px] border-ink bg-plate px-3 py-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]"
            >
              <span class="min-w-0 flex-1 font-bold" role="status">{{ t("pilot.picked", { n: picked.length }) }}</span>
              <button type="button" class="btn border-safe-ink bg-safe-ink text-white" :disabled="!picked.length" @click="startingPilot = true">{{ t("pilot.go") }}</button>
            </div>
            <p v-if="!tickets.length && ticketsLoaded && !ticketsError" class="text-ink-2">{{ t("project.ticketsNone") }}</p>
            <p v-if="!ticketsLoaded" role="status" class="text-ink-2">{{ t("project.ticketsLoading") }}</p>
          </section>
        </div>

        <section v-if="sessions.length" aria-labelledby="psessions-h">
          <h2 id="psessions-h" class="sign mb-2 text-[1.5rem]">{{ t("project.sessions") }}</h2>
          <div class="flex flex-col gap-2">
            <SessionPlate v-for="session in sessions" :key="session.id" :session="session" />
          </div>
        </section>
      </div>
    </template>
    <ConfirmDialog v-if="confirmingLoss" :title="t('project.syncLossTitle')" :text="t('project.syncLossText')" :no="t('project.syncLossNo')" :yes="t('project.syncLossYes')" @no="confirmingLoss = false" @yes="syncFolder(false, true)" />
  </main>
</template>
