<script setup lang="ts">
// A project's autopilot run: how far it got, why it paused, and each ticket with what the user can do about it.
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import SignIcon from "./SignIcon.vue";
import type { Sign } from "./SignIcon.vue";
import { api } from "../api.ts";
import { t, type Key } from "../i18n.ts";
import type { AutopilotItem, AutopilotRun, ItemState, Pool } from "../types.ts";

const props = defineProps<{ run: AutopilotRun; branch?: string; site?: string }>();
const emit = defineEmits<{ changed: [run: AutopilotRun] }>();

const busy = ref(false);
const error = ref("");
const armingStop = ref(false);
/** The ticket being taken out, and the tickets that would go with it. */
const removing = ref<{ ticket: number; with: number[] }>();
/** The ticket about to be marked as looked at: it leaves the list, so it asks first. */
const sureLooked = ref<number>();
/** The ticket whose changes the user is writing, and the text. */
const fixing = ref<number>();
const fixText = ref("");

async function markLooked(ticket: number) {
  await call(`/items/${ticket}/looked`);
  if (!error.value) sureLooked.value = undefined;
}

async function askFix(ticket: number) {
  await call(`/items/${ticket}/fix`, { text: fixText.value });
  if (!error.value) {
    fixing.value = undefined;
    fixText.value = "";
  }
}

const SIGN: Record<ItemState, Sign> = {
  queued: "idle",
  planning: "safe",
  approve: "must",
  building: "safe",
  "your-look": "must",
  waiting: "stop",
  merged: "ok",
};

const done = computed(() => props.run.items.filter((i) => i.state === "merged").length);
const toLook = computed(() => props.run.items.filter((i) => i.lookLater && !i.looked && i.state === "merged"));
const live = computed(() => props.run.state === "running" || props.run.state === "paused");

/** Dependencies of an item that are in the run and not merged yet. */
function waitsFor(item: AutopilotItem): number[] {
  return item.deps.filter((d) => props.run.items.some((i) => i.ticket === d && i.state !== "merged"));
}

async function call(path: string, body: unknown = {}) {
  busy.value = true;
  error.value = "";
  try {
    emit("changed", await api.post<AutopilotRun>(`/autopilot/${encodeURIComponent(props.run.id)}${path}`, body));
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

function stop() {
  if (!armingStop.value) return void (armingStop.value = true);
  armingStop.value = false;
  void call("/stop");
}

function goOn(line: number | "same") {
  const reserve = line === "same" ? undefined : (Object.fromEntries(Object.keys(props.run.options.reserve).map((p) => [p, line])) as Record<Pool, number>);
  void call("/resume", reserve ? { reserve } : {});
}

async function askRemove(ticket: number) {
  error.value = "";
  try {
    const needed = await api.get<number[]>(`/autopilot/${encodeURIComponent(props.run.id)}/items/${ticket}/dependents`);
    if (needed.length) removing.value = { ticket, with: needed };
    else await call(`/items/${ticket}/remove`);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

async function confirmRemove() {
  const r = removing.value;
  removing.value = undefined;
  if (r) await call(`/items/${r.ticket}/remove`, { withDependents: true });
}

const list = (ns: number[]) => ns.map((n) => `#${n}`).join(", ");
const POOL_LABELS: Record<Pool, string> = { "agy:gemini": "Gemini", "agy:claude": "Claude (Antigravity)", "claude-code": "Claude Code" };
const poolsLow = computed(() =>
  (props.run.pause?.pools ?? [])
    .map((p) => t("pilot.poolLow", { pool: POOL_LABELS[p.pool], left: Math.round(p.left * 100), line: Math.round(p.line * 100) }))
    .join(", "),
);
</script>

<template>
  <section class="mb-4 border-[3px] border-ink bg-white" aria-labelledby="pilot-h">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b-2 border-ink bg-plate px-3 py-2">
      <h2 id="pilot-h" class="sign text-[1.3rem]">{{ t("pilot.title") }}</h2>
      <span class="font-bold">{{ t("pilot.progress", { done, total: run.items.length }) }}</span>
      <span class="ml-auto text-[0.88rem]">{{ t(`pilot.state.${run.state}` as Key) }}</span>
    </div>
    <div class="h-2 bg-plate-2" aria-hidden="true">
      <div class="h-full bg-safe-ink transition-[width] duration-500" :style="{ width: `${run.items.length ? (done / run.items.length) * 100 : 0}%` }" />
    </div>

    <div v-if="run.state === 'paused'" role="status" class="m-3 flex items-start gap-2 border-2 border-must p-2 text-[0.9rem]">
      <SignIcon sign="warn" :size="22" class="mt-0.5 shrink-0" />
      <div class="min-w-0 flex-1">
        <p>
          {{
            run.pause?.reason === "quota"
              ? t("pilot.pausedQuota", { pools: poolsLow })
              : run.pause?.reason === "restart"
                ? t("pilot.pausedRestart")
                : t("pilot.pausedUser")
          }}
        </p>
        <div class="mt-2 flex flex-wrap gap-2">
          <template v-if="run.pause?.reason === 'quota'">
            <button type="button" class="btn btn-ink" :disabled="busy" @click="goOn(0.1)">{{ t("pilot.goOn10") }}</button>
            <button type="button" class="btn btn-line" :disabled="busy" @click="goOn(0)">{{ t("pilot.goOnAll") }}</button>
          </template>
          <button v-else type="button" class="btn btn-ink" :disabled="busy" @click="goOn('same')">{{ t("pilot.resume") }}</button>
        </div>
      </div>
    </div>

    <ol class="flex flex-col">
      <li v-for="item in run.items" :key="item.ticket" class="border-b border-ink/30 px-3 py-2.5 last:border-b-0" :class="{ 'opacity-70': item.state === 'merged' }">
        <div class="flex items-start gap-2.5">
          <SignIcon :sign="item.asks ? SIGN.waiting : SIGN[item.state]" :size="22" class="mt-0.5 shrink-0" />
          <div class="min-w-0 flex-1">
            <RouterLink :to="`/projects/${encodeURIComponent(run.project)}/tickets/${item.ticket}`" class="block leading-snug underline decoration-1 underline-offset-4"><span class="sign">#{{ item.ticket }}</span> <span class="font-bold">{{ item.title }}</span></RouterLink>
            <p v-if="item.asks" class="text-[0.86rem] font-bold text-stop">{{ t("pilot.asks") }}</p>
            <p v-else class="text-[0.86rem]" :class="item.state === 'waiting' ? 'font-bold text-stop' : 'text-ink-2'">
              {{ t(`pilot.item.${item.state}` as Key) }}
              <template v-if="item.state === 'queued' && waitsFor(item).length"> · {{ t("pilot.needs", { list: list(waitsFor(item)) }) }}</template>
            </p>
            <p v-if="(item.state === 'approve' || item.state === 'waiting') && item.reason" class="mt-1 text-[0.86rem] [overflow-wrap:anywhere]">
              {{ t(`pilot.reason.${item.reason}` as Key, { note: item.note ?? "" }) }}
            </p>
          </div>
        </div>
        <div v-if="live && item.state !== 'merged'" class="mt-2 flex flex-wrap gap-2 pl-8">
          <button v-if="item.state === 'approve'" type="button" class="btn btn-ink" :disabled="busy" @click="call(`/items/${item.ticket}/build`)">{{ t("pilot.build") }}</button>
          <button v-if="item.state === 'waiting'" type="button" class="btn btn-ink" :disabled="busy" @click="call(`/items/${item.ticket}/retry`)">{{ t("pilot.retry") }}</button>
          <button v-if="item.state === 'your-look'" type="button" class="btn btn-line" :disabled="busy" @click="call(`/items/${item.ticket}/later`)">{{ t("pilot.later") }}</button>
          <RouterLink v-if="item.session && item.state !== 'queued'" :to="`/sessions/${item.session}`" class="btn btn-line">{{ t("pilot.openSession") }}</RouterLink>
          <button type="button" class="btn btn-line" :disabled="busy" @click="askRemove(item.ticket)">{{ t("pilot.remove") }}</button>
        </div>
        <div v-if="removing?.ticket === item.ticket" role="alertdialog" class="mt-2 ml-8 border-2 border-must p-2 text-[0.9rem]">
          <p>{{ t("pilot.removeWith", { list: list(removing.with) }) }}</p>
          <div class="mt-2 flex flex-wrap gap-2">
            <button type="button" class="btn btn-ink" :disabled="busy" @click="confirmRemove">{{ t("pilot.removeAll", { n: removing.with.length + 1 }) }}</button>
            <button type="button" class="btn btn-line" @click="removing = undefined">{{ t("pilot.keep") }}</button>
          </div>
        </div>
      </li>
    </ol>

    <div v-if="toLook.length" class="border-t-2 border-ink p-3">
      <h3 class="font-bold">{{ t("pilot.lookTitle") }}</h3>
      <p class="text-[0.86rem] text-ink-2">{{ t("pilot.lookHint", { branch: branch ?? "develop" }) }}</p>
      <a v-if="site" :href="site" target="_blank" rel="noopener" class="btn btn-ink mt-2">{{ t("project.developSite") }}</a>
      <ul class="mt-3 flex flex-col">
        <li v-for="item in toLook" :key="item.ticket" class="border-t border-ink/30 py-3 last:pb-0">
          <p class="leading-snug [overflow-wrap:anywhere]"><span class="sign">#{{ item.ticket }}</span> {{ item.title }}</p>
          <div class="mt-2 flex flex-wrap gap-2">
            <RouterLink :to="`/projects/${encodeURIComponent(run.project)}/tickets/${item.ticket}`" class="btn btn-line">{{ t("ticket.see") }}</RouterLink>
            <button v-if="sureLooked !== item.ticket" type="button" class="btn btn-line" :disabled="busy" @click="(sureLooked = item.ticket), (fixing = undefined)">{{ t("pilot.looked") }}</button>
            <button v-if="fixing !== item.ticket" type="button" class="btn btn-line" :disabled="busy" @click="(fixing = item.ticket), (fixText = ''), (sureLooked = undefined)">{{ t("pilot.askFix") }}</button>
          </div>
          <div v-if="sureLooked === item.ticket" role="alert" class="mt-2 border-2 border-must p-2 text-[0.9rem]">
            <p class="font-bold">{{ t("pilot.lookedAsk", { n: item.ticket }) }}</p>
            <p class="mt-1">{{ t("pilot.lookedHint") }}</p>
            <div class="mt-2 flex flex-wrap gap-2">
              <button type="button" class="btn btn-line" @click="sureLooked = undefined">{{ t("pilot.lookedLater") }}</button>
              <button type="button" class="btn btn-ink" :disabled="busy" @click="markLooked(item.ticket)">{{ t("pilot.lookedGo") }}</button>
            </div>
          </div>
          <div v-if="fixing === item.ticket" class="mt-2 flex flex-col gap-2">
            <label :for="`fix-${item.ticket}`" class="text-[0.9rem] font-bold">{{ t("pilot.fixLabel", { n: item.ticket }) }}</label>
            <textarea :id="`fix-${item.ticket}`" v-model="fixText" rows="3" class="field w-full" :placeholder="t('pilot.fixHint')" />
            <div class="flex flex-wrap gap-2">
              <button type="button" class="btn btn-ink" :disabled="busy || !fixText.trim()" @click="askFix(item.ticket)">{{ t("pilot.fixGo") }}</button>
              <button type="button" class="btn btn-line" @click="fixing = undefined">{{ t("suggest.cancel") }}</button>
            </div>
          </div>
        </li>
      </ul>
    </div>

    <p v-if="error" role="alert" class="m-3 border-2 border-stop p-2 text-[0.9rem]">{{ error }}</p>
    <div v-if="live" class="flex flex-wrap gap-2 border-t-2 border-ink p-2">
      <button v-if="run.state === 'running'" type="button" class="btn btn-line" :disabled="busy" @click="call('/pause')">{{ t("pilot.pause") }}</button>
      <button type="button" class="btn" :class="armingStop ? 'border-stop bg-stop text-white' : 'btn-line'" :disabled="busy" @click="stop" @blur="armingStop = false">
        {{ armingStop ? t("pilot.stopConfirm") : t("pilot.stop") }}
      </button>
    </div>
  </section>
</template>
