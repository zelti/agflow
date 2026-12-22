<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import TopBar from "../components/TopBar.vue";
import Icon from "../components/Icon.vue";
import KitBadge from "../components/KitBadge.vue";
import SignIcon from "../components/SignIcon.vue";
import SessionPlate from "../components/SessionPlate.vue";
import { api } from "../api.ts";
import { t, type Key } from "../i18n.ts";
import { usePanel } from "../stores/panel.ts";
import { MODEL_PRESETS, presetBody } from "../models.ts";
import { policy, type Estimate, type FolderState, type KitUpdateResult, type SessionInfo, type Suggestion, type Ticket } from "../types.ts";

const props = defineProps<{ name: string }>();
const panel = usePanel();
const router = useRouter();

const project = computed(() => panel.status.projects.find((p) => p.name === props.name));
const sessions = computed(() => panel.status.sessions.filter((s) => s.project === props.name).slice(0, 12));
const tickets = ref<Ticket[]>([]);
const ticketsLoaded = ref(false);
const ticketsError = ref("");
const question = ref("");
/** chat: read-only question; free: a normal conversation that may change files; coordinator: tickets, plans, workers. */
type Mode = "chat" | "free" | "coordinator";
const mode = ref<Mode>("chat");
const MODES: { value: Mode; label: Key; hint: Key; action: Key }[] = [
  { value: "chat", label: "project.modeAsk", hint: "project.askHint", action: "project.ask" },
  { value: "free", label: "project.modeFree", hint: "project.freeHint", action: "project.talk" },
  { value: "coordinator", label: "project.modeCoordinate", hint: "project.coordinateHint", action: "project.coordinate" },
];
const current = computed(() => MODES.find((m) => m.value === mode.value) ?? MODES[0]!);
const folder = ref<FolderState>();
const folderOff = computed(() => !!folder.value && folder.value.branch !== folder.value.expected);
const preset = ref("");
const busy = ref(false);
const error = ref("");
/** The ticket whose Run button was tapped once and now asks for confirmation. */
const arming = ref<number>();
/** Double-tap confirmation for "Actualizar kit". */
const armingKit = ref(false);
const updatingKit = ref(false);
const kitResult = ref<KitUpdateResult>();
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
async function loadFolder() {
  try {
    folder.value = await api.get<FolderState>(`/projects/${encodeURIComponent(props.name)}/folder`);
  } catch {
    folder.value = undefined;
  }
}
onMounted(() => void Promise.all([loadTickets(), loadFolder(), panel.refreshKit()]));
watch(() => props.name, () => {
  armingKit.value = false;
  kitResult.value = undefined;
  void Promise.all([loadTickets(), loadFolder(), panel.refreshKit()]);
});

async function start(role: Mode | "planner" | "worker", ticket?: number) {
  busy.value = true;
  error.value = "";
  try {
    // A conversation already open on the main folder takes the new message instead of a second session;
    // asking for changes in an open read-only chat lets it make changes first, keeping its context.
    const talking = policy(role).conversation;
    const live = (s: SessionInfo) => s.project === props.name && !s.ticket && (s.state === "idle" || s.state === "running");
    const open = !talking
      ? undefined
      : policy(role).launchesSessions
        ? panel.status.sessions.find((s) => live(s) && policy(s.role).launchesSessions)
        : panel.status.sessions.find((s) => live(s) && policy(s.role).conversation && !policy(s.role).launchesSessions);
    if (open) {
      if (policy(open.role).allowChangesAs === role) await api.post(`/sessions/${open.id}/allow-changes`);
      await api.post(`/sessions/${open.id}/prompt`, { text: question.value });
      question.value = "";
      return void router.push(`/sessions/${open.id}`);
    }
    const info = await api.post<SessionInfo>("/sessions", {
      project: props.name,
      role,
      ...(ticket ? { ticket } : {}),
      ...(talking ? { prompt: question.value } : {}),
      ...presetBody(preset.value),
    });
    question.value = "";
    await panel.refresh();
    await router.push(`/sessions/${info.id}`);
  } catch (e) {
    error.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    busy.value = false;
    arming.value = undefined;
  }
}

/** The balancer's suggestion per ticket: who plans and who builds, from the estimate and the quota left. */
interface TicketSuggestion {
  estimate?: Estimate;
  planner: Suggestion | null;
  worker: Suggestion | null;
}
const suggestions = ref<Record<number, TicketSuggestion | "loading" | { error: string }>>({});
async function loadSuggestion(ticket: number) {
  suggestions.value[ticket] = "loading";
  try {
    suggestions.value[ticket] = await api.get<TicketSuggestion>(`/projects/${encodeURIComponent(props.name)}/tickets/${ticket}/suggest`);
  } catch (e) {
    suggestions.value[ticket] = { error: e instanceof Error ? e.message : String(e) };
  }
}

function run(ticket: number) {
  // The first tap shows who would build it (the suggestion), the second confirms.
  if (arming.value !== ticket) {
    arming.value = ticket;
    if (!preset.value && suggestions.value[ticket] === undefined) void loadSuggestion(ticket);
    return;
  }
  void start("worker", ticket);
}

/** "https://github.com/o/r/pull/63" → "63". */
const prNumber = (url: string) => /\/pull\/(\d+)/.exec(url)?.[1] ?? "";

async function updateKit() {
  if (!armingKit.value) return void (armingKit.value = true);
  armingKit.value = false;
  updatingKit.value = true;
  kitResult.value = undefined;
  try {
    kitResult.value = await api.post<KitUpdateResult>(`/projects/${encodeURIComponent(props.name)}/kit-update`);
    await Promise.all([panel.refresh(), panel.refreshKit()]);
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
          <div class="min-w-0 flex-1">
            <p class="truncate font-mono text-[0.8rem] text-ink-2">{{ project.path }}</p>
            <KitBadge
              :version="project.kitVersion"
              :latest="panel.status.kitLatest"
              :layout="projectKitInfo?.layout"
              :min="projectKitInfo?.min"
              :needs-update="projectKitInfo?.needsUpdate"
              long
            />
            <details v-if="projectKitInfo?.needsUpdate && projectKitInfo.changes?.length" class="mt-1 text-[0.85rem]">
              <summary class="cursor-pointer font-bold underline">{{ t("kit.changesTitle", { n: projectKitInfo.changes.length }) }}</summary>
              <ul class="mt-1 font-mono text-[0.78rem] [overflow-wrap:anywhere]">
                <li v-for="change in projectKitInfo.changes" :key="change">{{ change }}</li>
              </ul>
            </details>
          </div>
          <button
            type="button"
            class="btn"
            :class="armingKit ? 'bg-safe-ink text-white border-safe-ink' : 'btn-line'"
            :disabled="updatingKit"
            @click="updateKit"
            @blur="armingKit = false"
          >
            {{ updatingKit ? t("kit.updating") : armingKit ? t("kit.updateConfirm") : t("kit.update") }}
          </button>
        </div>
        <p v-if="updatingKit" role="status" class="mt-2 border-2 border-ink bg-white px-3 py-2 text-[0.88rem]">{{ t("kit.updatingHow") }}</p>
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
        <SignIcon sign="stop" :size="24" /> <span>{{ error }}</span>
      </div>

      <div class="lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-6">
        <div>
          <div v-if="folder && (folderOff || folder.changed || folder.behind)" role="status" class="mb-3 flex items-start gap-2.5 border-2 border-ink bg-white p-3 text-[0.9rem]">
            <SignIcon sign="warn" :size="24" />
            <span>
              <span v-if="folderOff" class="block">{{ t("project.folderOff", { branch: folder.branch, expected: folder.expected }) }}</span>
              <span v-if="folder.changed" class="block">{{ t("project.folderDirty", { n: folder.changed }) }}</span>
              <span v-if="folder.behind" class="block">{{ t("project.folderBehind", { n: folder.behind, expected: folder.expected }) }}</span>
            </span>
          </div>
          <form class="mb-6 border-2 border-ink bg-white" @submit.prevent="start(mode)">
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
            <textarea id="question" v-model="question" rows="3" class="block w-full resize-y border-y-2 border-ink bg-white px-3 py-2 text-[1rem] focus-visible:outline-offset-[-3px]" @keydown.enter.ctrl.prevent="start(mode)" @keydown.enter.meta.prevent="start(mode)" />
            <div class="flex flex-wrap items-center gap-2 p-2">
              <label for="model" class="sr-only">{{ t("project.model") }}</label>
              <select id="model" v-model="preset" class="field min-h-11 w-auto flex-1 py-1.5 text-[0.92rem]">
                <option v-for="p in MODEL_PRESETS" :key="p.value" :value="p.value">{{ p.value ? p.label : `${t("project.model")}: ${t("project.modelDefault")}` }}</option>
              </select>
              <button type="submit" class="btn btn-ink" :disabled="busy || !question.trim()"><Icon name="chat" /> {{ t(current.action) }}</button>
            </div>
          </form>

          <section class="mb-6" aria-labelledby="tickets-h">
            <h2 id="tickets-h" class="sign mb-2 text-[1.5rem]">{{ t("project.tickets") }}</h2>
            <p v-if="ticketsError" class="border-2 border-stop bg-white p-3">{{ ticketsError }}</p>
            <ul v-else-if="tickets.length" class="flex flex-col gap-2">
              <li v-for="ticket in tickets" :key="ticket.number" class="border-[3px] border-ink bg-plate">
                <div class="flex gap-3 px-3 pt-2.5">
                  <span class="sign text-[1.3rem]">#{{ ticket.number }}</span>
                  <span class="min-w-0 flex-1 pt-0.5 font-bold leading-snug">{{ ticket.title }}</span>
                </div>
                <div class="px-3 pt-1 text-[0.86rem]">
                  <button v-if="suggestions[ticket.number] === undefined" class="font-bold underline underline-offset-2" @click="loadSuggestion(ticket.number)">{{ t("suggest.show") }}</button>
                  <p v-else-if="suggestions[ticket.number] === 'loading'" class="text-ink-2">…</p>
                  <p v-else-if="'error' in (suggestions[ticket.number] as object)" class="text-stop">{{ (suggestions[ticket.number] as { error: string }).error }}</p>
                  <dl v-else class="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
                    <template v-for="row in [{ label: t('suggest.plan'), s: (suggestions[ticket.number] as TicketSuggestion).planner }, { label: t('suggest.work'), s: (suggestions[ticket.number] as TicketSuggestion).worker }]" :key="row.label">
                      <dt class="font-bold">{{ row.label }}</dt>
                      <dd class="min-w-0 break-words" :title="row.s?.reasons.join('; ')">{{ row.s ? row.s.line : t("suggest.none") }}</dd>
                    </template>
                    <dd v-if="!(suggestions[ticket.number] as TicketSuggestion).estimate" class="col-span-2 text-ink-2">{{ t("suggest.noEstimate") }}</dd>
                    <dd v-if="preset" class="col-span-2 text-ink-2">{{ t("suggest.manual") }}</dd>
                  </dl>
                </div>
                <div class="grid grid-cols-2 gap-2 p-2">
                  <button class="btn btn-line" :disabled="busy" @click="start('planner', ticket.number)"><Icon name="plan" /> {{ t("project.plan") }}</button>
                  <button class="btn" :class="arming === ticket.number ? 'bg-safe-ink text-white border-safe-ink' : 'btn-ink'" :disabled="busy" @click="run(ticket.number)" @blur="arming = undefined">
                    <Icon name="run" /> {{ arming === ticket.number ? t("project.runConfirm") : t("project.run") }}
                  </button>
                </div>
              </li>
            </ul>
            <p v-else-if="ticketsLoaded" class="text-ink-2">{{ t("project.ticketsNone") }}</p>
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
  </main>
</template>
