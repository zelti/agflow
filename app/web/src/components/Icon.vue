<script setup lang="ts">
/** Interface icons: one 2.4 stroke, square caps, drawn on a 24 grid. */
export type IconName = "back" | "settings" | "send" | "stop" | "check" | "x" | "chat" | "plan" | "run" | "bell" | "logout" | "release" | "chevron" | "terminal" | "sync" | "folder" | "file" | "image";
withDefaults(defineProps<{ name: IconName; size?: number }>(), { size: 22 });
</script>

<template>
  <svg :width="size" :height="size" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true" class="shrink-0">
    <path v-if="name === 'back'" d="M15 4 7 12l8 8" />
    <path v-else-if="name === 'chevron'" d="m9 4 8 8-8 8" />
    <template v-else-if="name === 'settings'">
      <path d="M4 6h16M4 12h16M4 18h16" />
      <rect x="7" y="4" width="3" height="4" fill="currentColor" stroke="none" />
      <rect x="14" y="10" width="3" height="4" fill="currentColor" stroke="none" />
      <rect x="9" y="16" width="3" height="4" fill="currentColor" stroke="none" />
    </template>
    <path v-else-if="name === 'send'" d="M4 12h15M13 6l6 6-6 6" />
    <rect v-else-if="name === 'stop'" x="6" y="6" width="12" height="12" fill="currentColor" stroke="none" />
    <path v-else-if="name === 'check'" d="m4.5 12.5 5 5 10-11" />
    <path v-else-if="name === 'x'" d="m6 6 12 12M18 6 6 18" />
    <path v-else-if="name === 'chat'" d="M4 5h16v11H10l-4 4v-4H4Z" />
    <path v-else-if="name === 'plan'" d="M5 4h14v16H5ZM9 9h6M9 13h6M9 17h3" />
    <path v-else-if="name === 'run'" d="M7 4.5v15l12-7.5Z" fill="currentColor" stroke-width="1" />
    <path v-else-if="name === 'bell'" d="M6 17V11a6 6 0 0 1 12 0v6l2 2H4ZM10 21h4" />
    <path v-else-if="name === 'logout'" d="M14 4H5v16h9M10 12h10M16 8l4 4-4 4" />
    <path v-else-if="name === 'release'" d="M10 4H4v16h16v-6M13 4h7v7M20 4l-9 9" />
    <path v-else-if="name === 'terminal'" d="M3 4h18v16H3ZM7 9l3 3-3 3M12 15h5" />
    <path v-else-if="name === 'folder'" d="M3 5h7l2 3h9v11H3Z" />
    <path v-else-if="name === 'file'" d="M6 3h8l4 4v14H6ZM13 3v5h5" />
    <path v-else-if="name === 'image'" d="M3 4h18v16H3ZM4 17l5-5 4 4 3-3 4 4M15 8.5h.01" />
    <path v-else-if="name === 'sync'" d="M19 9A7.5 7.5 0 0 0 5.5 7.5M5 4v4h4M5 15a7.5 7.5 0 0 0 13.5 1.5M19 20v-4h-4" />
  </svg>
</template>
