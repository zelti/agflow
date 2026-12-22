<script setup lang="ts">
import { computed } from "vue";
import { t } from "../i18n.ts";

/**
 * A project's kit status:
 * - For 2.1+ (`layout === "global"`): shows "kit al día" or yellow "actualización pendiente" from `needsUpdate`.
 * - For 1.x / 2.0.x (`layout === "repo"`): shows version and a yellow tag when a newer kit is available.
 */
const props = defineProps<{
  version?: string | undefined;
  latest?: string | undefined;
  layout?: "repo" | "global" | undefined;
  min?: string | undefined;
  /** The global kit installed on this computer (shown in the long form). */
  installed?: string | undefined;
  needsUpdate?: boolean | undefined;
  long?: boolean;
}>();

function older(a: string, b: string): boolean {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0;
  }
  return false;
}

const isGlobal = computed(() => props.layout === "global");
const outdated = computed(() =>
  isGlobal.value
    ? props.needsUpdate === true
    : (!!props.version && !!props.latest && older(props.version, props.latest)) || props.needsUpdate === true,
);
</script>

<template>
  <span class="inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.78rem]">
    <template v-if="isGlobal">
      <span v-if="outdated" class="bg-warn px-1.5 py-px font-bold text-ink">{{ t("kit.pending") }}</span>
      <span v-else class="font-mono text-ink-2">{{ t("kit.upToDate") }}</span>
      <span v-if="long && installed" class="font-mono text-ink-2">· {{ t("kit.installed", { v: installed }) }}</span>
    </template>
    <template v-else>
      <span class="font-mono text-ink-2">{{ version ? t("kit.version", { v: version }) : t("kit.unknown") }}</span>
      <span v-if="outdated" class="bg-warn px-1.5 py-px font-bold text-ink">{{ latest ? t("kit.newer", { v: latest }) : t("kit.pending") }}</span>
    </template>
  </span>
  <p v-if="!isGlobal && outdated && long" class="mt-1 max-w-prose text-[0.82rem] text-ink-2">{{ t("kit.howto") }}</p>
</template>
