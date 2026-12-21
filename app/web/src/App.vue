<script setup lang="ts">
import { RouterView, useRouter } from "vue-router";
import SignIcon from "./components/SignIcon.vue";
import { whenLoggedOut } from "./api.ts";
import { t } from "./i18n.ts";
import { usePanel } from "./stores/panel.ts";

const panel = usePanel();
const router = useRouter();
whenLoggedOut(() => {
  panel.loggedOut();
  void router.replace({ path: "/login", query: { next: router.currentRoute.value.fullPath } });
});
</script>

<template>
  <div v-if="!panel.reachable && panel.authenticated" role="alert" class="sticky top-0 z-30 border-b-2 border-ink bg-warn" style="padding-top: env(safe-area-inset-top)">
    <div class="mx-auto flex max-w-6xl items-center gap-2.5 px-3 py-2 font-bold"><SignIcon sign="warn" :size="22" /> {{ t("login.offline") }}</div>
  </div>
  <RouterView />
</template>
