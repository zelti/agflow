<script setup lang="ts">
import { RouterLink } from "vue-router";
import Icon from "./Icon.vue";
import { t } from "../i18n.ts";
import { checkTerminalOnce, terminalOn } from "../passkey.ts";

checkTerminalOnce();

defineProps<{ title?: string; sub?: string; back?: string }>();
</script>

<template>
  <header class="on-dark sticky top-0 z-20 bg-ink text-plate" style="padding-top: env(safe-area-inset-top)">
    <div class="mx-auto flex h-14 max-w-6xl items-center gap-2 px-2 sm:px-4">
      <RouterLink v-if="back" :to="back" class="grid size-11 place-items-center hover:bg-black" :aria-label="t('nav.back')">
        <Icon name="back" />
      </RouterLink>
      <RouterLink v-else to="/" class="flex h-11 items-center px-2 font-sign text-[1.6rem] font-bold leading-none tracking-tight">
        agflow
      </RouterLink>
      <div v-if="title" class="min-w-0 flex-1 leading-tight">
        <div class="sign truncate text-[1.25rem]">{{ title }}</div>
        <div v-if="sub" class="truncate text-[0.8rem] text-[#b8bcbe]">{{ sub }}</div>
      </div>
      <div v-else class="flex-1" />
      <slot />
      <RouterLink v-if="terminalOn" to="/terminal" class="grid size-11 place-items-center hover:bg-black" :aria-label="t('nav.terminal')">
        <Icon name="terminal" />
      </RouterLink>
      <RouterLink to="/settings" class="grid size-11 place-items-center hover:bg-black" :aria-label="t('nav.settings')">
        <Icon name="settings" />
      </RouterLink>
    </div>
  </header>
</template>
