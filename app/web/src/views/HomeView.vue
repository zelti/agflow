<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { RouterLink } from "vue-router";
import TopBar from "../components/TopBar.vue";
import KitBadge from "../components/KitBadge.vue";
import SignIcon from "../components/SignIcon.vue";
import Icon from "../components/Icon.vue";
import PermissionCard from "../components/PermissionCard.vue";
import SessionPlate from "../components/SessionPlate.vue";
import { api } from "../api.ts";
import { t } from "../i18n.ts";
import { usePanel } from "../stores/panel.ts";
import { POOLS } from "../../../src/shared/types.ts";

const panel = usePanel();
/** All three pools, always: a pool with no reading says so instead of disappearing. */
const pools = computed(() =>
  POOLS.map((pool) => {
    const quota = panel.status.quota.find((q) => q.pool === pool);
    if (!quota) return { pool, text: "?", level: "none" };
    const left = Math.min(quota.fiveHourRemaining, quota.weeklyRemaining);
    return { pool, text: `${Math.round(left * 100)} %`, level: left < 0.1 ? "stop" : left < 0.3 ? "warn" : "ok" };
  }),
);

function older(a: string, b: string): boolean {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0;
  }
  return false;
}

const kitNeedsInstall = computed(() => {
  const latest = panel.status.kitLatest;
  if (!latest) return false;
  const installed = panel.status.kitInstalled;
  return !installed || older(installed, latest);
});
const installingKit = ref(false);
const installMsg = ref("");
const installErr = ref("");

async function installKit() {
  installingKit.value = true;
  installMsg.value = "";
  installErr.value = "";
  try {
    const res = await api.post<{ installed?: string }>("/kit/install");
    await Promise.all([panel.refresh(), panel.refreshKit()]);
    installMsg.value = t("kit.installedOk", { v: res.installed ?? panel.status.kitLatest ?? "" });
  } catch (e) {
    installErr.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    installingKit.value = false;
  }
}

onMounted(() => void panel.refreshKit());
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

      <p v-for="agent in panel.status.signedOut ?? []" :key="agent" role="alert" class="mb-6 flex items-start gap-3 border-2 border-stop bg-white p-3">
        <SignIcon sign="stop" :size="26" class="shrink-0" />
        <span><strong>{{ t("signin.lost", { agent }) }}</strong> {{ t("signin.how") }}</span>
      </p>

      <div v-if="kitNeedsInstall" role="status" class="mb-6 flex flex-wrap items-center gap-3 border-2 border-ink bg-white p-3">
        <SignIcon sign="warn" :size="26" />
        <span class="min-w-0 flex-1 text-[0.92rem]">
          {{
            panel.status.kitInstalled
              ? t("kit.installBanner", { installed: panel.status.kitInstalled, latest: panel.status.kitLatest ?? "" })
              : t("kit.installMissing", { latest: panel.status.kitLatest ?? "" })
          }}
        </span>
        <button type="button" class="btn btn-ink" :disabled="installingKit" @click="installKit">
          {{ installingKit ? t("kit.installing") : t("kit.installBtn", { v: panel.status.kitLatest ?? "" }) }}
        </button>
      </div>
      <p v-if="installMsg" role="status" class="mb-4 flex items-center gap-2 border-2 border-ink bg-plate px-3 py-2 text-[0.9rem]">
        <SignIcon sign="ok" :size="22" /> {{ installMsg }}
      </p>
      <p v-if="installErr" role="alert" class="mb-4 flex items-center gap-2 border-2 border-stop bg-white px-3 py-2 text-[0.9rem]">
        <SignIcon sign="stop" :size="22" /> {{ installErr }}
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
      <!-- One line per pool; the gauges are on their own screen (/quota). -->
      <RouterLink to="/quota" class="mb-6 flex min-h-14 items-center gap-3 border-[3px] border-ink bg-plate px-3 py-2 hover:bg-plate-2" :aria-label="t('quota.open')">
        <span class="sign shrink-0 text-[1.2rem]">{{ t("home.quota") }}</span>
        <span class="flex min-w-0 flex-1 flex-wrap gap-x-3 gap-y-0.5 text-[0.85rem]">
          <span v-for="row in pools" :key="row.pool" class="whitespace-nowrap">
            {{ t(`poolShort.${row.pool}`) }}
            <span class="font-bold" :class="{ 'bg-warn px-1': row.level === 'warn', 'text-stop': row.level === 'stop' }">{{ row.text }}</span>
          </span>
        </span>
        <Icon name="chevron" :size="18" />
      </RouterLink>

      <section aria-labelledby="projects-h">
        <h2 id="projects-h" class="sign mb-2 text-[1.5rem]">{{ t("home.projects") }}</h2>
        <ul v-if="panel.status.projects.length" class="border-[3px] border-ink">
          <li v-for="project in panel.status.projects" :key="project.name" class="border-b-[3px] border-ink last:border-b-0">
            <RouterLink :to="`/projects/${encodeURIComponent(project.name)}`" class="flex min-h-14 items-center gap-3 px-3 py-2 hover:bg-plate-2">
              <span class="min-w-0 flex-1">
                <span class="block truncate font-bold">{{ project.name }}</span>
                <span class="block truncate font-mono text-[0.78rem] text-ink-2">{{ project.path }}</span>
                <KitBadge
                  :version="project.kitVersion"
                  :latest="panel.status.kitLatest"
                  :layout="panel.kitProject(project.name)?.layout"
                  :min="panel.kitProject(project.name)?.min"
                  :needs-update="panel.kitProject(project.name)?.needsUpdate"
                />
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
