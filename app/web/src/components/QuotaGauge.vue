<script setup lang="ts">
import { computed } from "vue";
import SignIcon from "./SignIcon.vue";
import { t, ago } from "../i18n.ts";
import type { QuotaSnapshot } from "../types.ts";

/** One pool's remaining quota as two gauges. Yellow under 30 %, red under 10 %. */
const props = defineProps<{ quota: QuotaSnapshot }>();

const rows = computed(() => [
  { label: t("quota.5h"), left: props.quota.fiveHourRemaining, resets: props.quota.fiveHourResetsAt },
  { label: t("quota.week"), left: props.quota.weeklyRemaining, resets: props.quota.weeklyResetsAt },
]);
const lowest = computed(() => Math.min(props.quota.fiveHourRemaining, props.quota.weeklyRemaining));
const level = (left: number) => (left < 0.1 ? "stop" : left < 0.3 ? "warn" : "ok");
const passed = (iso: string) => Date.parse(iso) <= Date.now();
/** Claude's reading comes from agflow's own sessions only (see the note under the gauges). */
const partial = computed(() => props.quota.pool === "claude-code");
</script>

<template>
  <div class="border-[3px] border-ink bg-plate px-3 pb-3 pt-2.5">
    <div class="mb-2 flex items-center gap-2">
      <span class="sign flex-1 text-[1.05rem]">{{ t(`pool.${quota.pool}`) }}</span>
      <SignIcon v-if="level(lowest) !== 'ok'" :sign="level(lowest) === 'stop' ? 'stop' : 'warn'" :size="22" />
      <span class="sr-only" v-if="level(lowest) !== 'ok'">{{ t("quota.low") }}</span>
    </div>
    <div v-for="row in rows" :key="row.label" class="mb-1.5 last:mb-0">
      <div class="flex items-baseline justify-between text-[0.85rem]">
        <span class="font-bold">{{ row.label }}</span>
        <span>
          <span class="font-bold">{{ Math.round(row.left * 100) }} %</span>
          <span v-if="row.resets" class="text-ink-2">
            · {{ passed(row.resets) ? t("quota.renewed") : t("quota.resets", { when: ago(row.resets) }) }}</span
          >
        </span>
      </div>
      <div
        class="mt-1 h-3 border-2 border-ink bg-white"
        role="meter"
        :aria-label="`${t(`pool.${quota.pool}`)} ${row.label}`"
        aria-valuemin="0"
        aria-valuemax="100"
        :aria-valuenow="Math.round(row.left * 100)"
      >
        <div
          class="h-full transition-[width] duration-500 ease-out"
          :class="{ 'bg-ink': level(row.left) === 'ok', 'bg-warn': level(row.left) === 'warn', 'bg-stop': level(row.left) === 'stop' }"
          :style="{ width: `${Math.max(0, Math.min(1, row.left)) * 100}%` }"
        />
      </div>
    </div>
    <p v-if="partial" class="mt-2 text-[0.8rem] leading-snug text-ink-2">
      {{ t("quota.read", { when: ago(quota.readAt) }) }} {{ t("quota.claude-note") }}
    </p>
  </div>
</template>
