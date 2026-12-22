<script setup lang="ts">
// A command as the agent ran it, in full; a long quoted argument written in markdown (a ticket or PR body) shows
// formatted in a box instead of as one long line of code.
import { computed } from "vue";
import Markdown from "./Markdown.vue";
import { commandParts } from "../timeline.ts";

const props = defineProps<{ text: string }>();
const parts = computed(() => commandParts(props.text));
</script>

<template>
  <span>
    <template v-for="(part, i) in parts" :key="i">
      <Markdown v-if="part.markdown" :text="part.text" class="my-1.5 block border-2 border-ink bg-plate px-3 py-1 font-sans text-[0.95rem] leading-relaxed" />
      <span v-else class="whitespace-pre-wrap break-words font-mono">{{ part.text }}</span>
    </template>
  </span>
</template>
