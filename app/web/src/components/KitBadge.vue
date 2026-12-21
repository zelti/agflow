<script setup lang="ts">
import { computed } from "vue";
import { t } from "../i18n.ts";

/** A project's kit version; a yellow tag when the agflow checkout has a newer one. */
const props = defineProps<{ version?: string | undefined; latest?: string | undefined; long?: boolean }>();

function older(a: string, b: string): boolean {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0;
  }
  return false;
}
const outdated = computed(() => !!props.version && !!props.latest && older(props.version, props.latest));
</script>

<template>
  <span class="inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.78rem]">
    <span class="font-mono text-ink-2">{{ version ? t("kit.version", { v: version }) : t("kit.unknown") }}</span>
    <span v-if="outdated" class="bg-warn px-1.5 py-px font-bold text-ink">{{ t("kit.newer", { v: latest ?? "" }) }}</span>
  </span>
  <p v-if="outdated && long" class="mt-1 max-w-prose text-[0.82rem] text-ink-2">{{ t("kit.howto") }}</p>
</template>
