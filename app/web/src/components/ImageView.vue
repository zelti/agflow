<script setup lang="ts">
// One picture of the conversation, large. Tapping it switches between fitting the screen and its real size.
import { onMounted, ref } from "vue";
import Icon from "./Icon.vue";
import { t } from "../i18n.ts";

defineProps<{ src: string }>();
const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLDialogElement>();
const real = ref(false);
onMounted(() => dialog.value?.showModal());
</script>

<template>
  <dialog ref="dialog" :aria-label="t('images.view')" class="m-0 h-dvh max-h-none w-screen max-w-none bg-ink p-0" @close="emit('close')">
    <div class="h-full w-full overflow-auto" :class="{ 'grid place-items-center': !real }">
      <img :src="src" :alt="t('images.view')" :class="real ? 'max-w-none cursor-zoom-out' : 'max-h-dvh max-w-full cursor-zoom-in object-contain'" @click="real = !real" />
    </div>
    <button type="button" class="btn btn-line fixed right-3 top-[calc(0.75rem+env(safe-area-inset-top))] !bg-white !px-3" :aria-label="t('images.close')" @click="dialog?.close()">
      <Icon name="x" />
    </button>
  </dialog>
</template>
