<script setup lang="ts">
// The markdown agents write: # headings, - / 1. lists, > quotes, `code`, **bold** and links. Nothing else, no HTML.
import { inline, lines } from "../timeline.ts";

defineProps<{ text: string }>();
</script>

<template>
  <div>
    <template v-for="(line, k) in lines(text)" :key="k">
      <component
        :is="line.kind === 'heading' ? `h${Math.min(line.level + 2, 6)}` : line.kind === 'quote' ? 'blockquote' : 'p'"
        class="whitespace-pre-wrap break-words"
        :class="{
          'mt-3 mb-1 font-bold': line.kind === 'heading',
          'text-[1.15rem]': line.kind === 'heading' && line.level <= 2,
          'my-1.5': line.kind === 'text',
          'my-0.5 flex gap-2': line.kind === 'bullet' || line.kind === 'number',
          'my-1 border-l-4 border-rule pl-3 text-ink-2': line.kind === 'quote',
        }"
        :style="line.kind === 'bullet' || line.kind === 'number' ? { paddingLeft: `${line.level * 1.25}rem` } : undefined"
      >
        <span v-if="line.kind === 'bullet'" class="shrink-0 font-bold" aria-hidden="true">•</span>
        <span v-else-if="line.kind === 'number'" class="shrink-0 font-bold tabular-nums">{{ line.mark }}.</span>
        <span class="min-w-0"><template v-for="(run, j) in inline(line.text)" :key="j"><code v-if="run.kind === 'code'" class="bg-plate-2 px-1 py-px font-mono text-[0.9em] [overflow-wrap:anywhere]">{{ run.text }}</code><strong v-else-if="run.kind === 'bold'" class="font-bold">{{ run.text }}</strong><a v-else-if="run.kind === 'link'" :href="run.href" target="_blank" rel="noopener noreferrer" class="underline decoration-2 underline-offset-2">{{ run.text }}</a><template v-else>{{ run.text }}</template></template></span>
      </component>
    </template>
  </div>
</template>
