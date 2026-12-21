<script setup lang="ts">
import { computed } from "vue";
import { RouterLink } from "vue-router";
import TopBar from "../components/TopBar.vue";
import KitBadge from "../components/KitBadge.vue";
import SignIcon from "../components/SignIcon.vue";
import Icon from "../components/Icon.vue";
import PermissionCard from "../components/PermissionCard.vue";
import SessionPlate from "../components/SessionPlate.vue";
import QuotaGauge from "../components/QuotaGauge.vue";
import { t } from "../i18n.ts";
import { usePanel } from "../stores/panel.ts";
import { POOLS } from "../../../src/shared/types.ts";

const panel = usePanel();
/** All three pools, always: a pool with no reading says so instead of disappearing. */
const pools = computed(() => POOLS.map((pool) => ({ pool, quota: panel.status.quota.find((q) => q.pool === pool) })));
</script>

<template>
  <TopBar />
  <main class="mx-auto max-w-6xl px-3 pb-[calc(2rem+env(safe-area-inset-bottom))] max-sm:has-[.dock]:pb-[calc(5.5rem+env(safe-area-inset-bottom))] pt-4 sm:px-4 lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-6">
    <div class="min-w-0">
      <!-- Mandatory: what waits for you. -->
      <section v-if="panel.status.permissions.length" class="mb-6 border-2 border-must" aria-labelledby="pending-h">
        <h2 id="pending-h" class="flex items-center gap-3 bg-must px-4 pb-2 pt-3 text-white">
          <SignIcon sign="must" :size="34" class="[&_circle]:fill-white [&_rect]:fill-must" />
          <span class="sign text-[1.7rem]">{{ t("home.pending") }}</span>
          <span class="sign ml-auto text-[1.7rem]">{{ panel.status.permissions.length }}</span>
        </h2>
        <div class="flex flex-col gap-[2px] bg-[#00527f]">
          <PermissionCard v-for="(request, i) in panel.status.permissions" :key="request.id" :request="request" show-session :dock="i === 0" />
        </div>
      </section>
      <p v-else-if="panel.loaded" class="mb-6 flex items-center gap-3 border-[3px] border-ink bg-plate px-3 py-2.5 font-bold">
        <SignIcon sign="ok" :size="26" />
        {{ t("home.pendingNone") }}
      </p>

      <section class="mb-6" aria-labelledby="sessions-h">
        <h2 id="sessions-h" class="sign mb-2 text-[1.5rem]">{{ t("home.sessions") }}</h2>
        <div v-if="panel.openSessions.length" class="flex flex-col gap-2">
          <SessionPlate v-for="session in panel.openSessions" :key="session.id" :session="session" />
        </div>
        <p v-else-if="panel.loaded" class="max-w-prose text-ink-2">{{ t("home.sessionsNone") }}</p>
      </section>

      <section v-if="panel.endedSessions.length" class="mb-6" aria-labelledby="ended-h">
        <h2 id="ended-h" class="sign mb-2 text-[1.2rem] text-ink-2">{{ t("home.recent") }}</h2>
        <div class="flex flex-col gap-2">
          <SessionPlate v-for="session in panel.endedSessions.slice(0, 6)" :key="session.id" :session="session" />
        </div>
      </section>
    </div>

    <aside class="min-w-0">
      <section class="mb-6" aria-labelledby="quota-h">
        <h2 id="quota-h" class="sign mb-2 text-[1.5rem]">{{ t("home.quota") }}</h2>
        <div class="grid gap-2 sm:grid-cols-3 lg:grid-cols-1">
          <template v-for="row in pools" :key="row.pool">
            <QuotaGauge v-if="row.quota" :quota="row.quota" />
            <div v-else class="border-[3px] border-ink bg-plate px-3 py-2.5">
              <div class="sign text-[1.05rem]">{{ t(`pool.${row.pool}`) }}</div>
              <p class="text-[0.88rem] text-ink-2">{{ t("quota.none") }}</p>
            </div>
          </template>
        </div>
      </section>

      <section aria-labelledby="projects-h">
        <h2 id="projects-h" class="sign mb-2 text-[1.5rem]">{{ t("home.projects") }}</h2>
        <ul v-if="panel.status.projects.length" class="border-[3px] border-ink">
          <li v-for="project in panel.status.projects" :key="project.name" class="border-b-[3px] border-ink last:border-b-0">
            <RouterLink :to="`/projects/${encodeURIComponent(project.name)}`" class="flex min-h-14 items-center gap-3 px-3 py-2 hover:bg-plate-2">
              <span class="min-w-0 flex-1">
                <span class="block truncate font-bold">{{ project.name }}</span>
                <span class="block truncate font-mono text-[0.78rem] text-ink-2">{{ project.path }}</span>
                <KitBadge :version="project.kitVersion" :latest="panel.status.kitLatest" />
              </span>
              <Icon name="chevron" :size="18" />
            </RouterLink>
          </li>
        </ul>
        <p v-else-if="panel.loaded" class="max-w-prose text-ink-2">{{ t("home.projectsNone") }}</p>
      </section>
    </aside>
  </main>
</template>
