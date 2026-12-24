<script setup lang="ts">
// A question that must be answered before something that cannot be undone. Esc and the first button say no.
import { onMounted, ref } from "vue";

defineProps<{ title: string; text: string; no: string; yes: string; busy?: boolean }>();
const emit = defineEmits<{ no: []; yes: [] }>();

const dialog = ref<HTMLDialogElement>();
onMounted(() => dialog.value?.showModal());
</script>

<template>
  <dialog
    ref="dialog"
    aria-labelledby="confirm-h"
    aria-describedby="confirm-p"
    class="m-auto w-[min(26rem,calc(100vw-1.5rem))] border-[3px] border-ink bg-white p-4 text-ink backdrop:bg-ink/60"
    @cancel.prevent="emit('no')"
  >
    <h2 id="confirm-h" class="text-[1.2rem] font-bold leading-snug">{{ title }}</h2>
    <p id="confirm-p" class="mt-2">{{ text }}</p>
    <div class="mt-4 flex flex-wrap justify-end gap-2">
      <button type="button" class="btn btn-line" @click="emit('no')">{{ no }}</button>
      <button type="button" class="btn btn-ink" :disabled="busy" @click="emit('yes')">{{ yes }}</button>
    </div>
  </dialog>
</template>
