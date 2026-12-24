<script setup lang="ts">
// A text an agent wrote: formatted prose, with its fenced code apart.
import Markdown from "./Markdown.vue";
import { blocks } from "../timeline.ts";

defineProps<{ text: string }>();
</script>

<template>
  <div class="max-w-[68ch]">
    <template v-for="(block, i) in blocks(text)" :key="i">
      <pre v-if="block.code" class="my-2 overflow-x-auto border-2 border-ink bg-white p-3 font-mono text-[0.85rem] leading-relaxed">{{ block.text }}</pre>
      <Markdown v-else :text="block.text" class="my-2 text-[1.02rem] leading-relaxed" :class="block.boxed ? 'border-2 border-ink bg-white px-3 py-1' : ''" />
    </template>
  </div>
</template>
