<script setup lang="ts">
// The autopilot's start sheet: the order the picked tickets will go in, open dependencies to include, and the two
// choices asked at the start (when to look at screens, where quota stops the run).
import { computed, ref, watch } from "vue";
import SignIcon from "./SignIcon.vue";
import { api } from "../api.ts";
import { t } from "../i18n.ts";
import type { AutopilotRun, Pool, Preflight, ScreensChoice } from "../types.ts";

const props = defineProps<{ project: string; picked: number[] }>();
const emit = defineEmits<{ started: [run: AutopilotRun]; cancel: []; include: [ticket: number] }>();

const POOL_LABELS: Record<Pool, string> = { "agy:gemini": "Gemini", "agy:claude": "Claude (Antigravity)", "claude-code": "Claude Code" };
const POOL_LIST = Object.keys(POOL_LABELS) as Pool[];

const check = ref<Preflight>();
const checking = ref(false);
const error = ref("");
const busy = ref(false);
const screens = ref<ScreensChoice>("each");
const quota = ref<"care" | "normal" | "own">("care");
const own = ref<Record<Pool, number>>({ "agy:gemini": 25, "agy:claude": 25, "claude-code": 25 });

async function load() {
  checking.value = true;
  error.value = "";
  try {
    check.value = await api.post<Preflight>(`/projects/${encodeURIComponent(props.project)}/autopilot/check`, { tickets: props.picked });
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    checking.value = false;
  }
}
watch(() => props.picked.join(","), load, { immediate: true });

const missing = computed(() =>
  Object.entries(check.value?.missing ?? {}).flatMap(([n, deps]) => deps.map((dep) => ({ n: Number(n), dep }))),
);
const ready = computed(() => !!check.value && !check.value.cycle && !missing.value.length);

function reserve(): Record<Pool, number> {
  if (quota.value === "own") return Object.fromEntries(POOL_LIST.map((p) => [p, Math.min(100, Math.max(0, own.value[p] || 0)) / 100])) as Record<Pool, number>;
  const line = quota.value === "care" ? 0.25 : 0.15;
  return Object.fromEntries(POOL_LIST.map((p) => [p, line])) as Record<Pool, number>;
}

async function start() {
  busy.value = true;
  error.value = "";
  try {
    emit("started", await api.post<AutopilotRun>(`/projects/${encodeURIComponent(props.project)}/autopilot`, { tickets: props.picked, screens: screens.value, reserve: reserve() }));
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="border-[3px] border-ink bg-white p-3 text-[0.92rem]" role="region" :aria-label="t('pilot.title')">
    <h3 class="sign text-[1.3rem]">{{ t("pilot.title") }}</h3>

    <p v-if="checking" role="status" class="mt-2 text-ink-2">{{ t("pilot.checking") }}</p>
    <template v-else-if="check">
      <p v-if="check.order.length" class="mt-1 font-bold">{{ t("pilot.order", { order: check.order.map((n) => `#${n}`).join(" → ") }) }}</p>
      <p v-if="check.cycle" class="mt-2 flex items-start gap-2 border-2 border-stop p-2">
        <SignIcon sign="stop" :size="20" class="mt-0.5 shrink-0" /> <span>{{ t("pilot.cycle", { list: check.cycle.map((n) => `#${n}`).join(", ") }) }}</span>
      </p>
      <div v-for="m in missing" :key="`${m.n}-${m.dep}`" class="mt-2 flex flex-wrap items-center gap-2 border-2 border-ink bg-plate p-2">
        <SignIcon sign="warn" :size="20" class="shrink-0" />
        <span class="min-w-0 flex-1">{{ t("pilot.missing", { n: m.n, dep: m.dep }) }}</span>
        <button type="button" class="btn btn-line" @click="emit('include', m.dep)">{{ t("pilot.include", { n: m.dep }) }}</button>
      </div>
    </template>

    <fieldset class="mt-4">
      <legend class="font-bold">{{ t("pilot.screens") }}</legend>
      <label v-for="opt in (['each', 'end'] as const)" :key="opt" class="mt-1.5 flex min-h-11 cursor-pointer items-start gap-3">
        <input v-model="screens" type="radio" name="pilot-screens" :value="opt" class="mt-1 size-5 shrink-0 accent-ink" />
        <span>
          <span class="block font-bold">{{ t(opt === "each" ? "pilot.screensEach" : "pilot.screensEnd") }}</span>
          <span class="block text-[0.82rem] text-ink-2">{{ t(opt === "each" ? "pilot.screensEachHint" : "pilot.screensEndHint") }}</span>
        </span>
      </label>
    </fieldset>

    <fieldset class="mt-4">
      <legend class="font-bold">{{ t("pilot.quota") }}</legend>
      <label v-for="opt in (['care', 'normal', 'own'] as const)" :key="opt" class="mt-1.5 flex min-h-11 cursor-pointer items-start gap-3">
        <input v-model="quota" type="radio" name="pilot-quota" :value="opt" class="mt-1 size-5 shrink-0 accent-ink" />
        <span>
          <span class="block font-bold">{{ t(opt === "care" ? "pilot.quotaCare" : opt === "normal" ? "pilot.quotaNormal" : "pilot.quotaOwn") }}</span>
          <span v-if="opt !== 'own'" class="block text-[0.82rem] text-ink-2">{{ t(opt === "care" ? "pilot.quotaCareHint" : "pilot.quotaNormalHint") }}</span>
        </span>
      </label>
      <div v-if="quota === 'own'" class="ml-8 mt-1 flex flex-col gap-1.5">
        <label v-for="pool in POOL_LIST" :key="pool" class="flex items-center gap-2">
          <span class="min-w-0 flex-1">{{ t("pilot.quotaPool", { pool: POOL_LABELS[pool] }) }}</span>
          <input v-model.number="own[pool]" type="number" min="0" max="100" step="5" inputmode="numeric" class="field min-h-11 w-20 py-1 text-right" />
          <span aria-hidden="true">%</span>
        </label>
      </div>
    </fieldset>

    <p v-if="error" role="alert" class="mt-3 border-2 border-stop p-2">{{ error }}</p>
    <div class="mt-4 grid grid-cols-2 gap-2">
      <button type="button" class="btn btn-line" :disabled="busy" @click="emit('cancel')">{{ t("suggest.cancel") }}</button>
      <button type="button" class="btn border-safe-ink bg-safe-ink text-white" :disabled="busy || checking || !ready" @click="start">
        {{ t("pilot.start", { n: picked.length }) }}
      </button>
    </div>
  </div>
</template>
