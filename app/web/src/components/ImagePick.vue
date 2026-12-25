<script setup lang="ts">
// The button that adds pictures to a message: on a phone it offers the gallery and the camera.
import { ref } from "vue";
import Icon from "./Icon.vue";
import { t } from "../i18n.ts";
import type { ImageDraft } from "../images.ts";

const props = defineProps<{ draft: ImageDraft }>();
const input = ref<HTMLInputElement>();

function picked() {
  const files = [...(input.value?.files ?? [])];
  input.value!.value = ""; // the same picture can be picked again after taking it out
  void props.draft.add(files);
}
</script>

<template>
  <button type="button" class="btn btn-line shrink-0 !px-3" :aria-label="t('images.add')" :title="t('images.add')" @click="input?.click()">
    <Icon name="image" />
  </button>
  <input ref="input" type="file" accept="image/*" multiple hidden @change="picked" />
</template>
