<script setup lang="ts">
import { computed, onMounted } from "vue";
import TopBar from "../components/TopBar.vue";
import QuotaGauge from "../components/QuotaGauge.vue";
import { t } from "../i18n.ts";
import { usePanel } from "../stores/panel.ts";
import { POOLS } from "../../../src/shared/types.ts";

const panel = usePanel();
/** All three pools, always: a pool with no reading says so instead of disappearing. */
const pools = computed(() => POOLS.map((pool) => ({ pool, quota: panel.status.quota.find((q) => q.pool === pool) })));

onMounted(() => void panel.refresh());
</script>

<template>
  <TopBar back="/" :title="t('quota.title')" />
  <main class="mx-auto max-w-3xl px-3 pb-[calc(2rem+env(safe-area-inset-bottom))] pt-4 sm:px-4">
    <p class="mb-4 max-w-prose text-[0.92rem] text-ink-2">{{ t("quota.intro") }}</p>
    <div class="grid gap-3">
      <template v-for="row in pools" :key="row.pool">
        <QuotaGauge v-if="row.quota" :quota="row.quota" />
        <div v-else class="border-[3px] border-ink bg-plate px-3 py-2.5">
          <div class="sign text-[1.05rem]">{{ t(`pool.${row.pool}`) }}</div>
          <p class="text-[0.88rem] text-ink-2">{{ t("quota.none") }}</p>
        </div>
      </template>
    </div>
  </main>
</template>
