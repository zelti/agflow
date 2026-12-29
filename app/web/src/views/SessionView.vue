<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from "vue";
import TopBar from "../components/TopBar.vue";
import Icon from "../components/Icon.vue";
import ModelOptions from "../components/ModelOptions.vue";
import Prose from "../components/Prose.vue";
import CommandText from "../components/CommandText.vue";
import SignIcon from "../components/SignIcon.vue";
import PermissionCard from "../components/PermissionCard.vue";
import DuetCard from "../components/DuetCard.vue";
import ImagePick from "../components/ImagePick.vue";
import ImageTray from "../components/ImageTray.vue";
import ImageView from "../components/ImageView.vue";
import { api, ApiError, followEvents } from "../api.ts";
import { t, kindLabel, ago } from "../i18n.ts";
import { clearDraft, draftOf } from "../drafts.ts";
import { useRouter } from "vue-router";
import { MODEL_PRESETS, presetBody } from "../models.ts";
import { usePanel } from "../stores/panel.ts";
import { SIGN_OF, stateLabel, where, modelLabel } from "../state.ts";
import { Timeline, toolTitle } from "../timeline.ts";
import { AGENTS, policy, type AgentKind, type LiveSession, type SessionInfo, type SessionState, type SiteInfo, type Ticket } from "../types.ts";

const props = defineProps<{ id: string }>();
const panel = usePanel();

const live = ref<LiveSession>();
const timeline = reactive(new Timeline());
/** The message being written: it stays when the user goes to another screen. */
const message = computed(() => draftOf(`session:${props.id}`));
const draft = computed({ get: () => message.value.text, set: (text) => void (message.value.text = text) });
const pictures = computed(() => message.value.pictures);
/** The picture open large, by its address. */
const viewing = ref("");
const imageUrl = (name: string) => `/api/sessions/${encodeURIComponent(props.id)}/images/${name}`;
const sending = ref(false);
const error = ref("");
const released = ref("");
/** The release button was tapped: the strip under the title asks before closing the session. */
const askRelease = ref(false);
const ended = ref(false);
const scroller = ref<HTMLElement>();
let stop = () => {};

const info = computed<SessionInfo | undefined>(() => live.value ?? panel.sessionById(props.id));
const state = computed<SessionState | undefined>(() => timeline.state ?? info.value?.state);
const pending = computed(() => live.value?.permissions ?? []);
/** Two models are on a question: the session may be idle while the second one still answers. */
const duetOn = computed(() => timeline.items.some((item) => item.kind === "duet" && item.state === "thinking"));
const working = computed(() => (duetOn.value && open.value) || state.value === "running" || state.value === "waiting-permission" || state.value === "starting");
const open = computed(() => !ended.value && state.value !== "closed" && state.value !== "failed");

async function loadLive() {
  try {
    live.value = await api.get<LiveSession>(`/sessions/${encodeURIComponent(props.id)}`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      live.value = undefined;
      ended.value = true;
    }
  }
}

function nearBottom(): boolean {
  const el = document.scrollingElement;
  return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 160;
}
async function toBottom(force = false) {
  if (!force && !nearBottom()) return;
  await nextTick();
  window.scrollTo({ top: document.body.scrollHeight });
}

function connect() {
  stop();
  Object.assign(timeline, new Timeline());
  ended.value = false;
  released.value = "";
  askRelease.value = false;
  void loadLive().then(() => toBottom(true));
  stop = followEvents(
    props.id,
    (event) => {
      const stick = nearBottom();
      timeline.add(event);
      // A new or answered permission changes the cards; the daemon has the options.
      if (event.event.type === "permission" || event.event.type === "permission-resolved" || event.event.type === "state") void loadLive().then(() => panel.refresh());
      if (stick) void toBottom(true);
    },
    () => {
      ended.value = true;
      void panel.refresh();
    },
  );
}
watch(() => props.id, connect, { immediate: true });
onBeforeUnmount(() => stop());

/** A closed session (a restart, a release by mistake) reopens where it was: same conversation, same folder. */
const resuming = ref(false);
async function resume() {
  resuming.value = true;
  error.value = "";
  try {
    await api.post(`/sessions/${encodeURIComponent(props.id)}/resume`);
    await panel.refresh();
    connect();
  } catch (e) {
    error.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    resuming.value = false;
  }
}

/** The ticket's own site (a worker builds there), to look at the work at any time; public when published. */
const siteInfo = ref<SiteInfo>();
const site = computed(() => (siteInfo.value?.published && siteInfo.value.publicUrl) || siteInfo.value?.url || undefined);
const siteBase = computed(() => (info.value?.ticket ? `/projects/${encodeURIComponent(info.value.project)}/tickets/${info.value.ticket}` : ""));
watch(
  () => (info.value?.role === "worker" ? siteBase.value : ""),
  async (base) => {
    siteInfo.value = undefined;
    if (base) siteInfo.value = await api.get<SiteInfo>(`${base}/site`).catch(() => undefined);
  },
  { immediate: true },
);
/** Puts the ticket's site on the tunnel, behind the DevForge password, or takes it off. */
const publishing = ref(false);
async function setPublished(on: boolean) {
  publishing.value = true;
  error.value = "";
  try {
    siteInfo.value = await api.post<SiteInfo>(`${siteBase.value}/${on ? "publish" : "unpublish"}`);
  } catch (e) {
    error.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    publishing.value = false;
  }
}

/** A ticket session that failed before its agent got going starts again, in the same worktree. */
const retryPreset = ref("");
const retrying = ref(false);
/** The session that took this one's place: the same ticket and role, started later, still open. */
const replacedBy = computed(() => {
  const me = info.value;
  if (!me?.ticket || open.value) return undefined;
  return panel.status.sessions.find(
    (s) => s.id !== me.id && s.project === me.project && s.ticket === me.ticket && s.role === me.role && s.createdAt > me.createdAt && s.state !== "closed" && s.state !== "failed",
  );
});
const canRetry = computed(() => !!info.value?.ticket && !info.value.acpSessionId && state.value === "failed" && !replacedBy.value);
async function retry() {
  retrying.value = true;
  error.value = "";
  try {
    const next = await api.post<SessionInfo>(`/sessions/${encodeURIComponent(props.id)}/retry`, retryPreset.value ? presetBody(retryPreset.value) : {});
    await panel.refresh();
    await router.push(`/sessions/${next.id}`);
  } catch (e) {
    // A slow start can lose the answer while the new session runs: if it is there, go to it.
    await panel.refresh();
    if (replacedBy.value) return void (await router.push(`/sessions/${replacedBy.value.id}`));
    error.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    retrying.value = false;
  }
}

async function send() {
  const sent = message.value;
  const text = sent.text.trim();
  if ((!text && !sent.pictures.items.length) || sending.value || sent.pictures.busy) return;
  sending.value = true;
  error.value = "";
  try {
    await api.post(`/sessions/${encodeURIComponent(props.id)}/prompt`, { text, ...sent.pictures.body() });
    clearDraft(sent);
    void toBottom(true);
  } catch (e) {
    error.value = e instanceof Error && /busy/.test(e.message) ? t("session.busy") : t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    sending.value = false;
  }
}

/** The sign on the strip: at work while either of the two is. */
const shownState = computed(() => (duetOn.value && open.value && state.value === "idle" ? "running" : state.value));
/** The last thing said is an answer from two models: another round can go over it. */
const canGoAgain = computed(() => {
  if (!open.value || state.value !== "idle" || duetOn.value) return false;
  const last = timeline.items.filter((item) => item.kind === "duet" || item.kind === "user").at(-1);
  return last?.kind === "duet" && (last.state === "final" || last.state === "agreed");
});
const goingAgain = ref(false);
async function again() {
  goingAgain.value = true;
  error.value = "";
  try {
    await api.post(`/sessions/${encodeURIComponent(props.id)}/again`);
  } catch (e) {
    error.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    goingAgain.value = false;
  }
}

/** Enter sends on a keyboard; on a touch screen Enter is a new line and the button sends. */
const touch = matchMedia("(pointer: coarse)").matches;
function enterToSend(event: KeyboardEvent) {
  if (touch) return;
  event.preventDefault();
  void send();
}

/** "Allow changes" on a read-only chat: first tap arms, second tap confirms. */
const allowArmed = ref(false);
const allowing = ref(false);
const canAllow = computed(() => !!info.value && policy(info.value.role).allowChangesAs !== undefined && !duetOn.value && state.value === "idle" && open.value);
async function allowChanges() {
  if (!allowArmed.value) return void (allowArmed.value = true);
  allowArmed.value = false;
  allowing.value = true;
  error.value = "";
  try {
    await api.post(`/sessions/${encodeURIComponent(props.id)}/allow-changes`);
    // The agent asked for this to do what it proposed: it goes on without waiting for another message.
    await api.post(`/sessions/${encodeURIComponent(props.id)}/prompt`, { text: t("session.allowedGoOn") });
    await loadLive();
    await panel.refresh();
  } catch (e) {
    error.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    allowing.value = false;
  }
}

/** A paused ticket session handed to another agent: it goes on in a new session, in the same worktree. */
const router = useRouter();
const handoffPreset = ref(MODEL_PRESETS.find((p) => p.value)?.value ?? "");
const handingOff = ref(false);
async function handoff() {
  handingOff.value = true;
  error.value = "";
  try {
    const next = await api.post<SessionInfo>(`/sessions/${encodeURIComponent(props.id)}/handoff`, presetBody(handoffPreset.value));
    await panel.refresh();
    await router.push(`/sessions/${next.id}`);
  } catch (e) {
    error.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    handingOff.value = false;
  }
}

/** A worker whose turn ended may have its PR reviewed by another model, picked here ("" = the other company). */
const workerIdle = computed(() => info.value?.role === "worker" && !!info.value.ticket && state.value === "idle" && open.value);
/** The worker's open PR, looked up each time its turn ends: Review PR shows only when there is one. */
const prUrl = ref("");
watch(workerIdle, async (idle) => {
  if (!idle) return;
  prUrl.value = (await api.get<{ pr?: string }>(`/sessions/${encodeURIComponent(props.id)}/pr`).catch(() => ({}) as { pr?: string })).pr ?? "";
}, { immediate: true });
const canReview = computed(() => workerIdle.value && !!prUrl.value);
const reviewOpen = ref(false);
const reviewPreset = ref("");
const reviewing = ref(false);
const reviewNote = ref("");
async function askReview() {
  reviewing.value = true;
  error.value = "";
  try {
    await api.post(`/sessions/${encodeURIComponent(props.id)}/review`, presetBody(reviewPreset.value));
    reviewOpen.value = false;
    reviewNote.value = t("session.reviewStarted");
  } catch (e) {
    error.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    reviewing.value = false;
  }
}

/** The PR that waits for the user's own look: only the latest one, while nothing was said after it. */
const yourReviewKey = computed(() => {
  const items = timeline.items;
  let at = items.length - 1;
  while (at >= 0 && items[at]!.kind !== "your-review") at--;
  if (at < 0 || items.slice(at + 1).some((item) => item.kind === "user")) return "";
  return workerIdle.value ? items[at]!.key : "";
});
const changesText = ref("");
const deciding = ref(false);
/** The run this worker belongs to, when the autopilot started it ("plan" marks its planners, not a run). */
const pilotRun = computed(() => (info.value?.autopilot && info.value.autopilot !== "plan" && info.value.ticket ? info.value.autopilot : undefined));

async function decide(kind: "accept" | "changes" | "later") {
  deciding.value = true;
  error.value = "";
  try {
    if (kind === "later") await api.post(`/autopilot/${encodeURIComponent(pilotRun.value!)}/items/${info.value!.ticket}/later`);
    else await api.post(`/sessions/${encodeURIComponent(props.id)}/${kind}`, kind === "changes" ? { text: changesText.value.trim() } : {});
    changesText.value = "";
  } catch (e) {
    error.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    deciding.value = false;
  }
}

async function cancel() {
  await api.post(`/sessions/${encodeURIComponent(props.id)}/cancel`).catch(() => {});
}

async function release() {
  askRelease.value = false;
  try {
    const result = await api.post<{ agent: AgentKind; acpSessionId?: string; cwd: string }>(`/sessions/${encodeURIComponent(props.id)}/release`);
    released.value = t("session.released", { agent: AGENTS[result.agent]?.label ?? result.agent, id: result.acpSessionId ?? "?", cwd: result.cwd });
    ended.value = true;
    await panel.refresh();
  } catch (e) {
    error.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  }
}

/** With two models the plan is on the ticket only when they are done, and the user has settled what they ask. */
const planSaved = computed(() => {
  const plans = timeline.items.flatMap((item) => (item.kind === "duet" && item.plan ? [item] : []));
  const last = plans.at(-1);
  return !last || (last.state !== "thinking" && last.state !== "decide" && plans.some((p) => p.saved));
});
const needsDecision = computed(() => state.value === "idle" && timeline.items.some((item) => item.kind === "duet" && item.state === "decide"));
/** A planner whose turn ended has saved its plan: the next step is to run the ticket. */
const planReady = computed(() => planSaved.value && info.value?.role === "planner" && !!info.value.ticket && state.value === "idle" && open.value);
/** A conversation about the project (not a ticket's session): ending it takes the user back to the project. */
const talk = computed(() => !!info.value && policy(info.value.role).conversation);
async function finish(query: Record<string, string> = {}) {
  const session = info.value;
  if (!session) return;
  askRelease.value = false;
  error.value = "";
  try {
    await api.post(`/sessions/${encodeURIComponent(props.id)}/release`);
    await panel.refresh();
    await router.push({ path: `/projects/${encodeURIComponent(session.project)}`, query });
  } catch (e) {
    error.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  }
}

/** A coordinator that created tickets and is done: the next step is to plan them, or to end the session. */
const createdReady = computed(() => !!info.value && policy(info.value.role).launchesSessions && timeline.created.length > 0 && state.value === "idle" && open.value);
/** The board's tickets nobody took, for the titles; undefined until they are read, or when the board does not answer. */
const board = ref<Ticket[]>();
watch(createdReady, async (ready) => {
  if (ready) board.value = await api.get<Ticket[]>(`/projects/${encodeURIComponent(info.value!.project)}/tickets`).catch(() => undefined);
});
/** The ones still to plan or build: a ticket already taken or done is no longer on that list. */
const created = computed(() =>
  timeline.created.flatMap((c) => {
    const ticket = board.value?.find((b) => b.number === c.ticket);
    return board.value && !ticket ? [] : [{ ...c, title: ticket?.title, planned: !!ticket?.planned }];
  }),
);

async function runPlanned() {
  const session = info.value;
  if (!session?.ticket) return;
  // The planner is done: close it (its plan is on the ticket) and open the ticket's Run confirmation.
  await api.post(`/sessions/${encodeURIComponent(props.id)}/release`).catch(() => {});
  await panel.refresh();
  await router.push({ path: `/projects/${encodeURIComponent(session.project)}`, query: { run: String(session.ticket) } });
}

function outcomeLabel(outcome: string): string {
  if (outcome === "cancelled") return t("perm.cancelled");
  return /reject|deny/i.test(outcome) ? t("perm.denied") : t("perm.approved");
}
/** Tool steps that asked for permission are shown by their permission card instead. */
const askedTitles = computed(() => new Set(timeline.items.flatMap((item) => (item.kind === "permission" ? [item.title] : []))));

const shown = computed(() => timeline.items.filter((item) => item.kind !== "tool" || !askedTitles.value.has(item.title)));

function toolSign(status?: string) {
  return status === "failed" ? "text-stop" : status === "completed" ? "text-safe-ink" : "text-ink-2";
}
</script>

<template>
  <TopBar :back="info ? `/projects/${encodeURIComponent(info.project)}` : '/'" :title="info ? where(info) : id" :sub="info ? `${info.id} · ${t(`role.${info.role}`)} · ${AGENTS[info.choice.agent].shortLabel} ${modelLabel(info.choice.model)}` : undefined">
    <button v-if="open && live && talk" type="button" class="sign h-11 shrink-0 px-2 text-[1.05rem] underline underline-offset-4 hover:bg-black" :aria-expanded="working ? askRelease : undefined" @click="working ? (askRelease = !askRelease) : finish()">
      {{ t("session.finish") }}
    </button>
    <button v-else-if="open && live" class="grid size-11 place-items-center hover:bg-black" :title="t('session.releaseHint')" :aria-label="t('session.release')" :aria-expanded="askRelease" @click="askRelease = !askRelease">
      <Icon name="release" />
    </button>
  </TopBar>

  <!-- State strip: the sign the session wears now. -->
  <div
    v-if="state"
    class="sticky top-[calc(3.5rem+env(safe-area-inset-top))] z-10 border-b-2 border-ink"
    :class="{
      'bg-must text-white': shownState === 'waiting-permission',
      'bg-safe-ink text-white': shownState === 'running',
      'bg-plate-2': shownState === 'idle' || shownState === 'starting' || shownState === 'closed',
      'bg-stop text-white': shownState === 'failed',
    }"
  >
    <div v-if="shownState === 'failed'" class="hazard h-1.5" aria-hidden="true" />
    <div class="mx-auto flex h-11 max-w-3xl items-center gap-2.5 px-3" role="status" aria-live="polite">
      <span :class="{ 'bg-white p-0.5': shownState === 'running' || shownState === 'waiting-permission' || shownState === 'failed' }"><SignIcon :sign="SIGN_OF[shownState!]" :size="22" /></span>
      <span class="sign text-[1.15rem]">{{ needsDecision ? t("duet.decideState") : stateLabel(shownState!, info?.role) }}</span>
      <span v-if="shownState === 'running'" class="ml-1 flex gap-1" aria-hidden="true">
        <span v-for="n in 3" :key="n" class="pulse size-1.5 bg-white" :style="{ animationDelay: `${n * 160}ms` }" />
      </span>
      <RouterLink v-if="info?.ticket" :to="`/projects/${encodeURIComponent(info.project)}/tickets/${info.ticket}`" class="ml-auto flex min-h-11 items-center font-bold underline underline-offset-4">
        {{ t("ticket.see") }}
      </RouterLink>
      <a v-if="site" :href="site" target="_blank" rel="noopener" class="ml-2 flex min-h-11 items-center gap-1.5 font-bold underline underline-offset-4" :title="site">
        {{ t("session.site") }} <span aria-hidden="true">↗</span>
      </a>
    </div>
    <div v-if="askRelease && open" class="border-t-2 border-ink bg-white text-ink" role="alert">
      <div class="mx-auto max-w-3xl px-3 py-3 text-[0.95rem]">
        <p class="font-bold">{{ t("session.releaseAsk") }}</p>
        <p class="mt-1">{{ t(info?.autopilot ? "session.releasePilot" : working ? "session.releaseWorking" : "session.releaseIdle") }}</p>
        <div class="mt-3 flex flex-wrap gap-2">
          <button type="button" class="btn btn-line" @click="askRelease = false">{{ t("session.releaseKeep") }}</button>
          <button type="button" class="btn border-stop bg-stop text-white" @click="talk ? finish() : release()">{{ t("session.releaseGo") }}</button>
        </div>
      </div>
    </div>
  </div>

  <main ref="scroller" class="mx-auto max-w-3xl px-3 pb-44 pt-4">
    <!-- The ticket's site on the phone: published over the tunnel, behind the DevForge password -->
    <section v-if="siteInfo?.publicUrl && (open || siteInfo.published)" class="mb-4 flex flex-col gap-2 border-2 border-ink bg-white p-3 text-[0.95rem]">
      <template v-if="siteInfo.published">
        <p class="font-bold">{{ t("site.publishedTitle") }}</p>
        <p class="break-all font-mono text-[0.85rem] text-ink-2">{{ siteInfo.publicUrl }}</p>
        <p class="text-[0.9rem] text-ink-2">{{ t("site.publishedHint") }}</p>
        <div class="flex flex-wrap gap-2">
          <a :href="siteInfo.publicUrl" target="_blank" rel="noopener" class="btn btn-ink"><Icon name="run" /> {{ t("site.open") }}</a>
          <button class="btn" type="button" :disabled="publishing" @click="setPublished(false)">{{ publishing ? t("site.working") : t("site.unpublish") }}</button>
        </div>
      </template>
      <template v-else>
        <p>{{ t("site.publishHint") }}</p>
        <div>
          <button class="btn btn-ink" type="button" :disabled="publishing" @click="setPublished(true)">
            <Icon name="run" /> {{ publishing ? t("site.publishing") : t("site.publish") }}
          </button>
        </div>
      </template>
    </section>
    <p v-if="!timeline.items.length && !pending.length" class="text-ink-2">{{ t("session.empty") }}</p>

    <ol class="flex flex-col gap-3">
      <li v-for="item in shown" :key="item.key">
        <!-- You -->
        <div v-if="item.kind === 'user'" class="ml-auto max-w-[88%] border-2 border-ink bg-ink px-3 py-2 text-plate sm:max-w-[75%]">
          <span class="sr-only">{{ t("session.you") }}: </span>
          <p v-if="item.text" class="whitespace-pre-wrap break-words">{{ item.text }}</p>
          <div v-if="item.images" class="flex flex-wrap gap-2 py-1">
            <button v-for="(name, i) in item.images" :key="name" type="button" class="border-2 border-plate" :aria-label="t('images.open', { n: i + 1 })" @click="viewing = imageUrl(name)">
              <img :src="imageUrl(name)" alt="" loading="lazy" class="block size-28 bg-white object-cover" />
            </button>
          </div>
        </div>

        <!-- Two models on the question -->
        <DuetCard v-else-if="item.kind === 'duet'" :duet="item" :open="open" />

        <!-- Agent -->
        <Prose v-else-if="item.kind === 'agent'" :text="item.text" />

        <!-- Reasoning, folded -->
        <details v-else-if="item.kind === 'thought'" class="max-w-[68ch] text-ink-2">
          <summary class="sign cursor-pointer text-[0.95rem] hover:text-ink">{{ t("session.thinking") }}</summary>
          <p class="mt-1 whitespace-pre-wrap break-words border-l-0 text-[0.92rem]">{{ item.text }}</p>
        </details>

        <!-- Tool step -->
        <div v-else-if="item.kind === 'tool'" class="flex items-baseline gap-2.5 text-[0.86rem]">
          <span class="size-2.5 shrink-0 translate-y-[0.05rem]" :class="item.status === 'completed' ? 'bg-safe' : item.status === 'failed' ? 'bg-stop' : 'border-2 border-ink-2'" aria-hidden="true" />
          <span v-if="item.toolKind" class="sign w-[4.75rem] shrink-0 text-[0.9rem]" :class="toolSign(item.status)">{{ kindLabel(item.toolKind) }}</span>
          <CommandText :text="toolTitle(item.title, item.toolKind)" class="min-w-0" />
        </div>

        <!-- Permission -->
        <template v-else-if="item.kind === 'permission'">
          <PermissionCard v-if="!item.outcome && pending.find((r) => r.id === item.requestId)" :request="pending.find((r) => r.id === item.requestId)!" @answered="loadLive" />
          <div v-else class="flex items-start gap-2.5 border-2 bg-white px-3 py-2" :class="item.outcome ? 'border-ink' : 'border-must'">
            <SignIcon :sign="!item.outcome ? 'must' : /reject|deny|cancel/i.test(item.outcome) ? 'stop' : 'ok'" :size="22" />
            <span class="min-w-0 flex-1">
              <CommandText :text="item.title" class="block text-[0.84rem]" />
              <span v-if="item.outcome" class="sign text-[0.95rem]" :class="/reject|deny|cancel/i.test(item.outcome) ? 'text-stop' : 'text-safe-ink'">{{ outcomeLabel(item.outcome) }}</span>
            </span>
          </div>
        </template>

        <!-- The session may make changes from here on -->
        <div v-else-if="item.kind === 'role'" class="flex items-center gap-2.5 border-2 border-ink bg-white px-3 py-2 text-[0.92rem] font-bold" role="note">
          <SignIcon sign="warn" :size="22" /> {{ t("session.nowFree") }}
        </div>

        <!-- A session this one started (a coordinator's planner or worker) has news -->
        <div v-else-if="item.kind === 'child'" class="flex flex-wrap items-center gap-x-3 gap-y-1 border-2 border-ink bg-white px-3 py-2 text-[0.92rem]" role="note">
          <SignIcon :sign="item.what === 'failed' ? 'stop' : 'safe'" :size="22" />
          <span class="min-w-0 flex-1 font-bold">{{ t(`child.${item.what}`, { ticket: item.ticket ?? "?", role: t(`role.${item.role}`).toLowerCase() }) }}</span>
          <RouterLink :to="`/sessions/${item.sessionId}`" class="font-bold underline underline-offset-2">{{ t("child.open") }}</RouterLink>
        </div>

        <!-- agflow paused the run: quota ran out or the safety brake tripped -->
        <div v-else-if="item.kind === 'paused'" class="flex flex-col gap-2 border-[3px] border-ink bg-white p-3 text-[0.95rem]" role="alert">
          <div class="flex items-start gap-2.5 font-bold">
            <SignIcon sign="warn" :size="24" />
            <span>{{ item.reason === "quota" ? t("paused.quota", { pool: item.pool }) : t("paused.brake", { detail: item.detail }) }}</span>
          </div>
          <p v-if="item.resetsAt" class="text-ink-2">{{ t("paused.resets", { when: ago(item.resetsAt) }) }}</p>
          <p>{{ t("paused.wait") }}</p>
          <template v-if="info?.ticket && open && state === 'idle'">
            <p>{{ t("paused.handoff") }}</p>
            <div class="flex flex-wrap items-center gap-2">
              <label :for="`handoff-${item.key}`" class="sr-only">{{ t("project.model") }}</label>
              <select :id="`handoff-${item.key}`" v-model="handoffPreset" class="field min-h-11 w-auto flex-1 py-1.5 text-[0.92rem]">
                <ModelOptions />
              </select>
              <button class="btn btn-ink" :disabled="handingOff" @click="handoff"><Icon name="run" /> {{ t("paused.handoffGo") }}</button>
            </div>
          </template>
        </div>

        <!-- The PR waits for the user's own look before the merge -->
        <div v-else-if="item.kind === 'your-review'" class="flex flex-col gap-3 border-[3px] border-ink bg-white p-3 text-[0.95rem]" :role="yourReviewKey === item.key ? 'alert' : undefined">
          <div class="flex items-start gap-2.5 font-bold">
            <SignIcon :sign="item.review === 'changes-left' ? 'warn' : 'safe'" :size="24" />
            <span>{{ t("yourReview.title") }}</span>
          </div>
          <p class="text-ink-2">{{ t(`yourReview.${item.review}`) }}</p>
          <div class="flex flex-wrap gap-2">
            <a v-if="item.site" :href="site ?? item.site" target="_blank" rel="noopener" class="btn btn-ink"><Icon name="run" /> {{ t("yourReview.site") }}</a>
            <a :href="item.pr" target="_blank" rel="noopener" class="btn btn-line">{{ t("yourReview.pr") }}</a>
          </div>
          <template v-if="yourReviewKey === item.key">
            <button class="btn bg-safe-ink text-white border-safe-ink" type="button" :disabled="deciding" @click="decide('accept')">{{ t("yourReview.accept") }}</button>
            <template v-if="pilotRun">
              <button class="btn btn-line" type="button" :disabled="deciding" @click="decide('later')">{{ t("yourReview.later") }}</button>
              <p class="-mt-1 text-[0.86rem] text-ink-2">{{ t("yourReview.laterHint") }}</p>
            </template>
            <label :for="`changes-${item.key}`" class="font-bold">{{ t("yourReview.changes") }}</label>
            <textarea :id="`changes-${item.key}`" v-model="changesText" rows="3" class="field w-full" :placeholder="t('yourReview.changesHint')" />
            <button class="btn btn-line" type="button" :disabled="deciding || !changesText.trim()" @click="decide('changes')">{{ t("yourReview.changesGo") }}</button>
          </template>
        </div>

        <!-- End of turn -->
        <div v-else-if="item.kind === 'turn'" class="flex items-center gap-3 text-[0.8rem] text-ink-2" role="separator">
          <span class="h-0.5 flex-1 bg-rule" />
          <span class="sign">{{ t("session.turnEnd") }}{{ item.stopReason !== "end_turn" ? ` · ${item.stopReason}` : "" }}</span>
          <span class="h-0.5 flex-1 bg-rule" />
        </div>

        <!-- Error -->
        <div v-else-if="item.kind === 'error'" class="flex items-start gap-2.5 border-2 border-stop bg-white p-3">
          <SignIcon sign="stop" :size="22" />
          <span class="break-words">{{ item.message }}</span>
        </div>
      </li>
    </ol>

    <div v-if="canGoAgain" class="mt-4">
      <button type="button" class="btn btn-line" :disabled="goingAgain" @click="again"><Icon name="sync" /> {{ t("duet.again") }}</button>
      <p class="mt-1 text-[0.88rem] text-ink-2">{{ t(info?.role === "planner" ? "duet.againPlanHint" : "duet.againHint") }}</p>
    </div>

    <section v-if="canReview" class="mt-4 border-2 border-ink bg-white p-3">
      <button v-if="!reviewOpen" class="btn btn-line" @click="reviewOpen = true"><Icon name="plan" /> {{ t("session.review") }}</button>
      <template v-else>
        <p class="text-[0.92rem]">{{ t("session.reviewHint") }}</p>
        <a :href="prUrl" target="_blank" rel="noopener noreferrer" class="mt-1 block break-all font-mono text-[0.85rem] underline">{{ prUrl }}</a>
        <label for="review-pick" class="mt-2 block font-bold">{{ t("settings.reviewWho") }}</label>
        <select id="review-pick" v-model="reviewPreset" class="field mt-1 min-h-11 w-full py-1.5 text-[0.92rem]">
          <option value="">{{ t("settings.reviewSuggested") }}</option>
          <ModelOptions />
        </select>
        <div class="mt-3 grid grid-cols-2 gap-2">
          <button class="btn btn-line" type="button" @click="reviewOpen = false">{{ t("suggest.cancel") }}</button>
          <button class="btn bg-safe-ink text-white border-safe-ink" type="button" :disabled="reviewing" @click="askReview">{{ t("session.reviewGo") }}</button>
        </div>
      </template>
      <p v-if="reviewNote" role="status" class="mt-2 font-bold">{{ reviewNote }}</p>
    </section>

    <section v-if="planReady && info?.ticket" class="mt-4 flex items-start gap-2.5 border-[3px] border-ink bg-white p-3" aria-live="polite">
      <SignIcon sign="ok" :size="24" class="mt-0.5 shrink-0" />
      <div class="min-w-0 flex-1">
        <p class="font-bold">{{ t("session.planDone", { n: info.ticket }) }}</p>
        <p class="mt-1 text-[0.92rem] text-ink-2">{{ t("session.planNext") }}</p>
        <button class="btn btn-ink mt-3" @click="runPlanned"><Icon name="run" /> {{ t("session.planRun", { n: info.ticket }) }}</button>
      </div>
    </section>

    <section v-if="createdReady" class="mt-4 border-[3px] border-ink bg-white p-3" aria-live="polite">
      <h2 v-if="created.length" class="sign text-[1.3rem]">{{ t("created.title") }}</h2>
      <ul v-if="created.length" class="mt-1 divide-y-2 divide-rule">
        <li v-for="c in created" :key="c.ticket" class="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
          <div class="min-w-[12rem] flex-1">
            <p class="font-bold leading-snug [overflow-wrap:anywhere]">#{{ c.ticket }} {{ c.title }}</p>
            <p v-if="c.after" class="text-[0.86rem] text-ink-2">{{ t("created.after", { tickets: c.after.map((n) => `#${n}`).join(", ") }) }}</p>
            <p v-if="c.planned" class="text-[0.86rem] text-ink-2">{{ t("ticket.planned") }}</p>
          </div>
          <button type="button" class="btn btn-ink" @click="finish({ plan: String(c.ticket) })"><Icon name="plan" /> {{ t(c.planned ? "project.replan" : "project.plan") }}</button>
        </li>
      </ul>
      <p v-if="created.length" class="text-[0.9rem] text-ink-2">{{ t("created.hint") }}</p>
      <button type="button" class="btn btn-line mt-3" @click="finish()">{{ t("session.finishThis") }}</button>
    </section>

    <p v-if="released" class="mt-4 border-2 border-ink bg-white p-3 text-[0.95rem]">{{ released }}</p>
    <div v-if="!open" class="mt-4 flex flex-wrap items-center gap-3 text-ink-2">
      <p v-if="!released" class="flex items-center gap-2.5"><SignIcon sign="off" :size="22" /> {{ t("session.ended") }}</p>
      <button v-if="info?.acpSessionId" class="btn btn-ink" type="button" :disabled="resuming" @click="resume">
        <Icon name="run" /> {{ resuming ? t("session.resuming") : t("session.resume") }}
      </button>
    </div>
    <div v-if="replacedBy" class="mt-3 flex flex-wrap items-center gap-3 border-[3px] border-ink bg-white p-3 text-[0.95rem]" role="status">
      <SignIcon sign="safe" :size="24" />
      <p class="min-w-0 flex-1 font-bold">{{ t("session.replaced") }}</p>
      <RouterLink :to="`/sessions/${replacedBy.id}`" class="btn btn-ink"><Icon name="run" /> {{ t("session.replacedGo") }}</RouterLink>
    </div>
    <div v-if="retrying" class="mt-3 flex items-center gap-3 border-[3px] border-ink bg-white p-3 text-[0.95rem] font-bold" role="status">
      <span class="size-5 animate-spin rounded-full border-[3px] border-ink border-t-transparent" aria-hidden="true"></span>
      <span>{{ t("session.relaunching") }}</span>
    </div>
    <div v-else-if="!open && canRetry" class="mt-3 flex flex-col gap-2 border-2 border-ink bg-white p-3 text-[0.95rem]">
      <p>{{ t("session.retryHint") }}</p>
      <div class="flex flex-wrap items-center gap-2">
        <label for="retry-model" class="sr-only">{{ t("project.model") }}</label>
        <select id="retry-model" v-model="retryPreset" class="field min-h-11 w-auto flex-1 py-1.5 text-[0.92rem]">
          <option value="">{{ t("session.retrySame") }}</option>
          <ModelOptions />
        </select>
        <button class="btn btn-ink" type="button" :disabled="retrying" @click="retry"><Icon name="run" /> {{ retrying ? t("session.retrying") : t("session.retry") }}</button>
      </div>
    </div>
    <p v-if="!open && error" role="alert" class="mt-3 text-[0.9rem] font-bold text-stop">{{ error }}</p>
  </main>

  <!-- Composer -->
  <form v-if="open" class="fixed inset-x-0 bottom-0 z-20 border-t-2 border-ink bg-plate" style="padding-bottom: env(safe-area-inset-bottom)" @submit.prevent="send">
    <p v-if="error" role="alert" class="mx-auto max-w-3xl px-3 pt-2 text-[0.9rem] font-bold text-stop">{{ error }}</p>
    <div v-if="canAllow || allowing" class="mx-auto flex max-w-3xl flex-wrap items-center gap-x-3 gap-y-1 px-2 pt-2">
      <button
        type="button"
        class="btn min-h-10 py-1 text-[0.9rem]"
        :class="allowArmed ? 'border-warn bg-warn text-ink' : 'btn-line'"
        :disabled="allowing"
        @click="allowChanges"
        @blur="allowArmed = false"
      >
        <Icon name="run" /> {{ allowArmed ? t("session.allowChangesConfirm") : t("session.allowChanges") }}
      </button>
      <span v-if="allowArmed" class="min-w-0 flex-1 text-[0.82rem] text-ink-2">{{ t("session.allowChangesHint") }}</span>
    </div>
    <ImageTray :draft="pictures" :sending="sending" class="mx-auto max-w-3xl px-2 pt-2" />
    <div class="mx-auto flex max-w-3xl items-end gap-2 p-2">
      <ImagePick :draft="pictures" />
      <label for="draft" class="sr-only">{{ t("session.placeholder") }}</label>
      <textarea
        id="draft"
        v-model="draft"
        rows="1"
        :placeholder="t('session.placeholder')"
        class="field max-h-40 min-h-12 min-w-0 flex-1 resize-none [field-sizing:content]"
        @paste="pictures.paste($event)"
        @keydown.enter.exact="enterToSend"
      />
      <!-- Two models at work: a message written now stops them and goes first. -->
      <button v-if="working && !(duetOn && (draft.trim() || pictures.items.length))" type="button" class="btn border-stop bg-stop text-white hover:bg-[#a50d26]" @click="cancel">
        <Icon name="stop" /> <span class="max-sm:sr-only">{{ t("session.stop") }}</span>
      </button>
      <button v-else type="submit" class="btn btn-ink" :disabled="sending || pictures.busy > 0 || (!draft.trim() && !pictures.items.length)">
        <Icon name="send" /> <span class="max-sm:sr-only">{{ t("session.send") }}</span>
      </button>
    </div>
  </form>
  <ImageView v-if="viewing" :src="viewing" @close="viewing = ''" />
</template>

<style scoped>
.pulse {
  animation: pulse 1.2s ease-out infinite;
}
@keyframes pulse {
  0%,
  100% {
    opacity: 0.35;
  }
  40% {
    opacity: 1;
  }
}
</style>
