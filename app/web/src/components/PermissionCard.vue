<script setup lang="ts">
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import Icon from "./Icon.vue";
import { api } from "../api.ts";
import { t, ago, kindLabel } from "../i18n.ts";
import { usePanel } from "../stores/panel.ts";
import { where, modelLabel } from "../state.ts";
import type { PermissionRequest } from "../types.ts";

/** One permission request on the blue mandatory plate: what the agent wants, and your answer. */
const props = defineProps<{ request: PermissionRequest; showSession?: boolean; dock?: boolean }>();
const emit = defineEmits<{ answered: [] }>();
const panel = usePanel();
const busy = ref(false);
const error = ref("");
const session = computed(() => panel.sessionById(props.request.sessionId));
const canAlways = computed(() => props.request.options.some((o) => o.kind === "allow_always" && !/bypass/i.test(`${o.optionId} ${o.name}`)));

async function answer(decision: "allow" | "allow-always" | "deny") {
  busy.value = true;
  error.value = "";
  try {
    await api.post(`/permissions/${encodeURIComponent(props.request.id)}`, { decision });
    emit("answered");
    await panel.refresh();
  } catch (e) {
    error.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <article class="bg-must text-white">
    <div class="flex items-baseline justify-between gap-3 px-4 pt-3 text-[0.85rem] text-must-ink">
      <RouterLink v-if="showSession && session" :to="`/sessions/${session.id}`" class="on-dark truncate font-bold underline decoration-2">
        {{ where(session) }} · {{ t(`role.${session.role}`) }} · {{ modelLabel(session.choice.model) }}
      </RouterLink>
      <span v-else-if="request.kind" class="sign text-[0.95rem]">{{ kindLabel(request.kind) }}</span>
      <span class="shrink-0">{{ ago(request.createdAt) }}</span>
    </div>
    <p class="px-4 pb-3 pt-1 text-[0.92rem] leading-snug break-words whitespace-pre-wrap">
      <span v-if="showSession && request.kind" class="sign mr-2 bg-white px-1.5 py-px text-[0.85rem] text-must">{{ kindLabel(request.kind) }}</span>
      <span class="font-mono">{{ request.title }}</span>
    </p>
    <!-- On a phone the first card's answer sits at thumb height, docked to the bottom edge. -->
    <div
      class="on-dark grid grid-cols-2 gap-[2px] border-t-2 border-[#00527f] bg-[#00527f]"
      :class="dock ? 'dock max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-20 max-sm:border-t-[3px] max-sm:border-ink max-sm:pb-[env(safe-area-inset-bottom)]' : ''"
    >
      <button class="btn bg-white text-must border-white hover:bg-must-ink" :disabled="busy" @click="answer('allow')">
        <Icon name="check" /> {{ t("perm.approve") }}
      </button>
      <button class="btn bg-must text-white border-must hover:bg-[#00527f]" :disabled="busy" @click="answer('deny')">
        <Icon name="x" /> {{ t("perm.deny") }}
      </button>
    </div>
    <button
      v-if="canAlways"
      class="on-dark block w-full px-4 py-2.5 text-left text-[0.9rem] font-bold text-must-ink underline decoration-2 underline-offset-4 hover:text-white disabled:opacity-50"
      :disabled="busy"
      @click="answer('allow-always')"
    >
      {{ t("perm.always") }}
    </button>
    <p v-if="error" class="bg-stop px-4 py-2 text-[0.9rem]" role="alert">{{ error }}</p>
  </article>
</template>
