<script setup lang="ts">
import { RouterLink } from "vue-router";
import SignIcon from "./SignIcon.vue";
import Icon from "./Icon.vue";
import { t, ago } from "../i18n.ts";
import { SIGN_OF, stateLabel, where, modelLabel } from "../state.ts";
import { AGENTS, type SessionInfo } from "../types.ts";

defineProps<{ session: SessionInfo }>();
</script>

<template>
  <RouterLink
    :to="`/sessions/${session.id}`"
    class="group relative flex items-stretch border-[3px] border-ink bg-plate hover:bg-plate-2"
    :class="{ 'border-stop': session.state === 'failed', 'border-must': session.state === 'waiting-permission', 'opacity-75': session.state === 'closed' }"
  >
    <span v-if="session.state === 'failed'" class="hazard absolute inset-x-0 top-0 h-1.5" aria-hidden="true" />
    <!-- Combination sign: the pictogram in its own field, the text panel beside it. -->
    <span class="grid w-14 shrink-0 place-items-center border-r-[3px] border-[inherit] bg-white"><SignIcon :sign="SIGN_OF[session.state]" :size="34" /></span>
    <span class="flex min-w-0 flex-1 items-center gap-3 py-2.5 pl-3 pr-2">
    <span class="min-w-0 flex-1">
      <span class="block truncate text-[1.05rem] font-bold">{{ where(session) }}</span>
      <span v-if="session.title" class="block truncate text-[0.95rem]">{{ session.title }}</span>
      <span class="block text-[0.88rem] leading-snug text-ink-2 sm:truncate">
        {{ t(`role.${session.role}`) }} · <span class="max-sm:hidden">{{ `${AGENTS[session.choice.agent].shortLabel}\u00a0` }}</span>{{ modelLabel(session.choice.model) }}
      </span>
    </span>
    <span class="shrink-0 text-right">
      <span
        class="sign block text-[0.95rem]"
        :class="{
          'text-must': session.state === 'waiting-permission',
          'text-safe-ink': session.state === 'running',
          'text-stop': session.state === 'failed',
          'text-ink-2': session.state === 'closed',
        }"
        ><span :class="{ 'max-sm:hidden': session.state === 'waiting-permission' }">{{ stateLabel(session.state, session.role) }}</span
        ><span v-if="session.state === 'waiting-permission'" class="sm:hidden">{{ t("state.waiting-permission.short") }}</span></span
      >
      <span class="block text-[0.8rem] text-ink-2">{{ ago(session.updatedAt) }}</span>
    </span>
    <Icon name="chevron" :size="18" class="text-ink-2 group-hover:text-ink" />
    </span>
  </RouterLink>
</template>
