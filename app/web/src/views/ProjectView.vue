<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import TopBar from "../components/TopBar.vue";
import Icon from "../components/Icon.vue";
import KitBadge from "../components/KitBadge.vue";
import SignIcon from "../components/SignIcon.vue";
import SessionPlate from "../components/SessionPlate.vue";
import { api } from "../api.ts";
import { t } from "../i18n.ts";
import { usePanel } from "../stores/panel.ts";
import { MODEL_PRESETS, presetBody } from "../models.ts";
import type { SessionInfo, Ticket } from "../types.ts";

const props = defineProps<{ name: string }>();
const panel = usePanel();
const router = useRouter();

const project = computed(() => panel.status.projects.find((p) => p.name === props.name));
const sessions = computed(() => panel.status.sessions.filter((s) => s.project === props.name).slice(0, 12));
const tickets = ref<Ticket[]>([]);
const ticketsLoaded = ref(false);
const ticketsError = ref("");
const question = ref("");
const preset = ref("");
const busy = ref(false);
const error = ref("");
/** The ticket whose Run button was tapped once and now asks for confirmation. */
const arming = ref<number>();

async function loadTickets() {
  ticketsError.value = "";
  try {
    tickets.value = await api.get<Ticket[]>(`/projects/${encodeURIComponent(props.name)}/tickets`);
  } catch (e) {
    ticketsError.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    ticketsLoaded.value = true;
  }
}
onMounted(loadTickets);
watch(() => props.name, loadTickets);

async function start(role: "chat" | "planner" | "worker", ticket?: number) {
  busy.value = true;
  error.value = "";
  try {
    // A chat already open on the main checkout takes the new question instead of a second session.
    const open = role === "chat" ? panel.status.sessions.find((s) => s.project === props.name && s.role === "chat" && !s.ticket && (s.state === "idle" || s.state === "running")) : undefined;
    if (open) {
      await api.post(`/sessions/${open.id}/prompt`, { text: question.value });
      question.value = "";
      return void router.push(`/sessions/${open.id}`);
    }
    const info = await api.post<SessionInfo>("/sessions", {
      project: props.name,
      role,
      ...(ticket ? { ticket } : {}),
      ...(role === "chat" ? { prompt: question.value } : {}),
      ...presetBody(preset.value),
    });
    question.value = "";
    await panel.refresh();
    await router.push(`/sessions/${info.id}`);
  } catch (e) {
    error.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    busy.value = false;
    arming.value = undefined;
  }
}

function run(ticket: number) {
  if (arming.value !== ticket) return void (arming.value = ticket);
  void start("worker", ticket);
}
</script>

<template>
  <TopBar back="/" :title="name" :sub="project ? `${project.board}${project.stack ? ` · ${project.stack}` : ''}` : undefined" />
  <main class="mx-auto max-w-6xl px-3 pb-[calc(2rem+env(safe-area-inset-bottom))] pt-4 sm:px-4">
    <p v-if="panel.loaded && !project" class="flex items-center gap-2 border-2 border-stop bg-white p-3"><SignIcon sign="stop" :size="24" /> {{ t("project.notFound") }}</p>
    <template v-else>
      <div v-if="project" class="mb-4">
        <p class="truncate font-mono text-[0.8rem] text-ink-2">{{ project.path }}</p>
        <KitBadge :version="project.kitVersion" :latest="panel.status.kitLatest" long />
      </div>

      <div v-if="error" role="alert" class="mb-4 flex items-start gap-2.5 border-2 border-stop bg-white p-3">
        <SignIcon sign="stop" :size="24" /> <span>{{ error }}</span>
      </div>

      <div class="lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-6">
        <div>
          <form class="mb-6 border-2 border-ink bg-white" @submit.prevent="start('chat')">
            <label for="question" class="sign block px-3 pt-3 text-[1.35rem]">{{ t("project.ask") }}</label>
            <p class="px-3 pb-2 text-[0.88rem] text-ink-2">{{ t("project.askHint") }}</p>
            <textarea id="question" v-model="question" rows="3" class="block w-full resize-y border-y-2 border-ink bg-white px-3 py-2 text-[1rem] focus-visible:outline-offset-[-3px]" @keydown.enter.ctrl.prevent="start('chat')" @keydown.enter.meta.prevent="start('chat')" />
            <div class="flex flex-wrap items-center gap-2 p-2">
              <label for="model" class="sr-only">{{ t("project.model") }}</label>
              <select id="model" v-model="preset" class="field min-h-11 w-auto flex-1 py-1.5 text-[0.92rem]">
                <option v-for="p in MODEL_PRESETS" :key="p.value" :value="p.value">{{ p.value ? p.label : `${t("project.model")}: ${t("project.modelDefault")}` }}</option>
              </select>
              <button type="submit" class="btn btn-ink" :disabled="busy || !question.trim()"><Icon name="chat" /> {{ t("project.ask") }}</button>
            </div>
          </form>

          <section class="mb-6" aria-labelledby="tickets-h">
            <h2 id="tickets-h" class="sign mb-2 text-[1.5rem]">{{ t("project.tickets") }}</h2>
            <p v-if="ticketsError" class="border-2 border-stop bg-white p-3">{{ ticketsError }}</p>
            <ul v-else-if="tickets.length" class="flex flex-col gap-2">
              <li v-for="ticket in tickets" :key="ticket.number" class="border-[3px] border-ink bg-plate">
                <div class="flex gap-3 px-3 pt-2.5">
                  <span class="sign text-[1.3rem]">#{{ ticket.number }}</span>
                  <span class="min-w-0 flex-1 pt-0.5 font-bold leading-snug">{{ ticket.title }}</span>
                </div>
                <div class="grid grid-cols-2 gap-2 p-2">
                  <button class="btn btn-line" :disabled="busy" @click="start('planner', ticket.number)"><Icon name="plan" /> {{ t("project.plan") }}</button>
                  <button class="btn" :class="arming === ticket.number ? 'bg-safe-ink text-white border-safe-ink' : 'btn-ink'" :disabled="busy" @click="run(ticket.number)" @blur="arming = undefined">
                    <Icon name="run" /> {{ arming === ticket.number ? t("project.runConfirm") : t("project.run") }}
                  </button>
                </div>
              </li>
            </ul>
            <p v-else-if="ticketsLoaded" class="text-ink-2">{{ t("project.ticketsNone") }}</p>
          </section>
        </div>

        <section v-if="sessions.length" aria-labelledby="psessions-h">
          <h2 id="psessions-h" class="sign mb-2 text-[1.5rem]">{{ t("project.sessions") }}</h2>
          <div class="flex flex-col gap-2">
            <SessionPlate v-for="session in sessions" :key="session.id" :session="session" />
          </div>
        </section>
      </div>
    </template>
  </main>
</template>
