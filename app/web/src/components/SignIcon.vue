<script setup lang="ts">
/**
 * Safety-sign pictograms (ISO 7010 shapes): circle = mandatory, triangle = warning,
 * square = safe condition, ringed slash = prohibited. Neutral shapes for idle and closed.
 */
export type Sign = "must" | "warn" | "safe" | "ok" | "stop" | "idle" | "off";
withDefaults(defineProps<{ sign: Sign; size?: number }>(), { size: 28 });
</script>

<template>
  <svg :width="size" :height="size" viewBox="0 0 32 32" aria-hidden="true" class="shrink-0">
    <template v-if="sign === 'must'">
      <circle cx="16" cy="16" r="15" fill="var(--color-must)" />
      <rect x="14" y="7" width="4" height="12" fill="#fff" />
      <rect x="14" y="21.5" width="4" height="4" fill="#fff" />
    </template>
    <template v-else-if="sign === 'warn'">
      <path d="M16 2.5 30.5 28.5H1.5Z" fill="var(--color-warn)" stroke="var(--color-ink)" stroke-width="2.4" stroke-linejoin="round" />
      <rect x="14.4" y="11" width="3.2" height="9.5" fill="var(--color-ink)" />
      <rect x="14.4" y="22.5" width="3.2" height="3.2" fill="var(--color-ink)" />
    </template>
    <template v-else-if="sign === 'safe'">
      <rect x="1" y="1" width="30" height="30" fill="var(--color-safe)" />
      <path d="M12 8.5v15l12-7.5Z" fill="#fff" />
    </template>
    <template v-else-if="sign === 'ok'">
      <rect x="1" y="1" width="30" height="30" fill="var(--color-safe)" />
      <path d="m8 16.5 5.5 5.5L24.5 10" fill="none" stroke="#fff" stroke-width="3.6" stroke-linecap="square" />
    </template>
    <template v-else-if="sign === 'stop'">
      <circle cx="16" cy="16" r="15" fill="#fff" />
      <circle cx="16" cy="16" r="12.6" fill="none" stroke="var(--color-stop)" stroke-width="4.4" />
      <path d="M7.1 7.1 24.9 24.9" stroke="var(--color-stop)" stroke-width="4.4" />
    </template>
    <template v-else-if="sign === 'idle'">
      <rect x="2" y="2" width="28" height="28" fill="none" stroke="var(--color-ink)" stroke-width="2.6" />
      <rect x="10.5" y="10" width="3.6" height="12" fill="var(--color-ink)" />
      <rect x="17.9" y="10" width="3.6" height="12" fill="var(--color-ink)" />
    </template>
    <template v-else>
      <rect x="2" y="2" width="28" height="28" fill="none" stroke="var(--color-ink-2)" stroke-width="2.6" />
      <rect x="9" y="14.5" width="14" height="3" fill="var(--color-ink-2)" />
    </template>
  </svg>
</template>
