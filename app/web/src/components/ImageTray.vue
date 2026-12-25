<script setup lang="ts">
// The pictures that go with the message being written, each with a button to take it out.
import Icon from "./Icon.vue";
import { t } from "../i18n.ts";
import type { ImageDraft } from "../images.ts";

defineProps<{ draft: ImageDraft; sending?: boolean }>();
</script>

<template>
  <div v-if="draft.items.length || draft.busy || draft.error" class="flex flex-col gap-1.5" aria-live="polite">
    <ul v-if="draft.items.length" class="flex gap-2 overflow-x-auto">
      <li v-for="(image, i) in draft.items" :key="image.id" class="relative shrink-0 border-2 border-ink bg-white">
        <img :src="image.url" :alt="t('images.nth', { n: i + 1 })" class="block h-20 w-20 object-cover" />
        <button type="button" class="absolute right-0 top-0 grid size-9 place-items-center bg-ink text-plate disabled:opacity-45" :disabled="sending" :aria-label="t('images.remove', { n: i + 1 })" @click="draft.remove(image.id)">
          <Icon name="x" :size="18" />
        </button>
      </li>
    </ul>
    <p v-if="sending && draft.items.length" class="text-[0.88rem] font-bold">{{ t("images.sending") }}</p>
    <p v-else-if="draft.busy" class="text-[0.88rem] text-ink-2">{{ t("images.preparing") }}</p>
    <p v-if="draft.error" role="alert" class="text-[0.88rem] font-bold text-stop">{{ draft.error }}</p>
  </div>
</template>
