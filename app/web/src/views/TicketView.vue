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
/** Changes asked for on a merged ticket: the form, its text, and the ticket they became. */
const fixing = ref(false);
const fixText = ref("");
const sending = ref(false);
const fixError = ref("");
const fixed = ref<{ ticket: number; building: boolean }>();
const project = computed(() => `/projects/${encodeURIComponent(props.name)}`);

watch(
  () => [props.name, props.n],
  async () => {
    const base = `${project.value}/tickets/${encodeURIComponent(props.n)}`;
    ticket.value = undefined;
    site.value = undefined;
    error.value = "";
    fixing.value = false;
    fixed.value = undefined;
    void api.get<SiteInfo>(`${base}/site`).then((s) => (site.value = (s.published && s.publicUrl) || s.url || undefined), () => {});
    try {
      ticket.value = await api.get<TicketDetail>(base);
    } catch (e) {
      error.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
    }
  },
  { immediate: true },
);

async function askFix() {
  sending.value = true;
  fixError.value = "";
  try {
    fixed.value = await api.post(`${project.value}/tickets/${encodeURIComponent(props.n)}/fix`, { text: fixText.value });
    fixing.value = false;
    fixText.value = "";
  } catch (e) {
    fixError.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    sending.value = false;
  }
}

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
        <button v-if="ticket.merged && !fixing" type="button" class="btn btn-line" @click="fixing = true">{{ t("pilot.askFix") }}</button>
      </div>
      <form v-if="fixing" class="mt-3 flex flex-col gap-2 border-[3px] border-ink bg-white p-3" @submit.prevent="askFix">
        <label for="fix" class="font-bold">{{ t("pilot.fixLabel", { n }) }}</label>
        <textarea id="fix" v-model="fixText" rows="4" maxlength="4000" class="field w-full" :placeholder="t('pilot.fixHint')" />
        <p v-if="fixError" role="alert" class="border-2 border-stop p-2 text-[0.9rem]">{{ fixError }}</p>
        <div class="flex flex-wrap gap-2">
          <button type="submit" class="btn btn-ink" :disabled="sending || !fixText.trim()">{{ t("pilot.fixGo") }}</button>
          <button type="button" class="btn btn-line" @click="fixing = false">{{ t("suggest.cancel") }}</button>
        </div>
      </form>
      <div v-if="fixed" role="status" class="mt-3 border-[3px] border-ink bg-white p-3">
        <p class="font-bold">{{ t("ticket.fixed", { n: fixed.ticket }) }}</p>
        <p class="mt-1 text-[0.92rem]">{{ t(fixed.building ? "ticket.fixedBuilding" : "ticket.fixedWaits") }}</p>
        <RouterLink :to="project" class="btn btn-line mt-2">{{ t("ticket.goProject") }}</RouterLink>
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
