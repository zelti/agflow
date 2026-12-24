<script setup lang="ts">
// A ticket to judge: what it asks for, the plan, and what happened with it.
import { computed, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import TopBar from "../components/TopBar.vue";
import Prose from "../components/Prose.vue";
import { api } from "../api.ts";
import { t } from "../i18n.ts";
import type { SiteInfo, TicketDetail } from "../types.ts";

const props = defineProps<{ name: string; n: string }>();

const ticket = ref<TicketDetail>();
const site = ref<string>();
const error = ref("");
const project = computed(() => `/projects/${encodeURIComponent(props.name)}`);

watch(
  () => [props.name, props.n],
  async () => {
    const base = `${project.value}/tickets/${encodeURIComponent(props.n)}`;
    ticket.value = undefined;
    site.value = undefined;
    error.value = "";
    void api.get<SiteInfo>(`${base}/site`).then((s) => (site.value = (s.published && s.publicUrl) || s.url || undefined), () => {});
    try {
      ticket.value = await api.get<TicketDetail>(base);
    } catch (e) {
      error.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
    }
  },
  { immediate: true },
);

const when = (at: string) => new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
</script>

<template>
  <TopBar :back="project" :title="t('ticket.title', { n })" :sub="name" />
  <main class="mx-auto max-w-3xl px-3 pb-[calc(2rem+env(safe-area-inset-bottom))] pt-4 sm:px-4">
    <p v-if="error" role="alert" class="border-2 border-stop bg-white p-3">{{ error }}</p>
    <p v-else-if="!ticket" role="status" class="text-ink-2">{{ t("ticket.loading") }}</p>
    <template v-else>
      <h1 class="text-[1.3rem] font-bold leading-snug [overflow-wrap:anywhere]">{{ ticket.title }}</h1>
      <div class="mt-3 flex flex-wrap gap-2">
        <a v-if="site" :href="site" target="_blank" rel="noopener" class="btn btn-ink">{{ t("session.site") }}</a>
        <RouterLink v-if="ticket.plan" to="#plan" replace class="btn btn-line">{{ t("ticket.goPlan") }}</RouterLink>
      </div>

      <section class="mt-5 border-[3px] border-ink bg-white" aria-labelledby="request-h">
        <h2 id="request-h" class="sign border-b-2 border-ink bg-plate px-3 py-2 text-[1.3rem]">{{ t("ticket.request") }}</h2>
        <Prose v-if="ticket.request" :text="ticket.request" class="px-3 py-1" />
        <p v-else class="p-3 text-ink-2">{{ t("ticket.noRequest") }}</p>
      </section>

      <section id="plan" class="mt-5 scroll-mt-20 border-[3px] border-ink bg-white" aria-labelledby="plan-h">
        <div class="flex flex-wrap items-center gap-x-3 border-b-2 border-ink bg-plate px-3 py-2">
          <h2 id="plan-h" class="sign text-[1.3rem]">{{ t("ticket.plan") }}</h2>
          <span v-if="ticket.estimate" class="text-[0.88rem]">{{ t("ticket.size", { size: ticket.estimate.size }) }}</span>
        </div>
        <Prose v-if="ticket.plan" :text="ticket.plan" class="px-3 py-1" />
        <p v-else class="p-3 text-ink-2">{{ t("ticket.noPlan") }}</p>
      </section>

      <details v-if="ticket.notes.length" open class="mt-5 border-[3px] border-ink bg-white">
        <summary class="sign min-h-11 cursor-pointer bg-plate px-3 py-2 text-[1.3rem]">{{ t("ticket.notes", { n: ticket.notes.length }) }}</summary>
        <div v-for="(note, i) in ticket.notes" :key="i" class="border-t border-ink/30 px-3 py-2">
          <p class="text-[0.86rem] text-ink-2">{{ note.at ? when(note.at) : note.author }}</p>
          <Prose :text="note.text" />
        </div>
      </details>
    </template>
  </main>
</template>
