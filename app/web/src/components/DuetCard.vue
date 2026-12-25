<script setup lang="ts">
// Two models on one question: how it goes, and what each one said (folded once there is a final answer).
import { computed } from "vue";
import Prose from "./Prose.vue";
import SignIcon from "./SignIcon.vue";
import { t } from "../i18n.ts";
import { toolTitle, type Duet } from "../timeline.ts";

const props = defineProps<{ duet: Duet; open: boolean }>();

/** The conversation ended (a restart, a release) before they did. */
const state = computed(() => (props.duet.state === "thinking" && !props.open ? "stopped" : props.duet.state));
const thinking = computed(() => state.value === "thinking");
const mine = computed(() => props.duet.mine.flatMap((i) => (i.kind === "agent" ? [i.text] : [])).join("\n\n"));
const theirs = computed(() => (props.duet.theirs ?? "").replace(/^\W*VERDICT:.*$/gim, "").trim());
const errors = computed(() => props.duet.mine.flatMap((i) => (i.kind === "error" && !i.message.startsWith("read-only session: refused") ? [i.message] : [])));
/** The step the first one is on, so a long wait shows life. */
const step = computed(() => {
  const last = props.duet.mine.at(-1);
  return last?.kind === "tool" ? toolTitle(last.title, last.toolKind) : "";
});
/** The only answer there is must be in sight. */
const unfolded = computed(() => (props.duet.plan && state.value === "agreed") || state.value === "alone-a" || state.value === "alone-b" || state.value === "stopped");
const title = computed(() => {
  const { a, b, round, plan, mineDone, saved } = props.duet;
  if (plan) {
    if (state.value === "thinking") return mineDone ? t("duet.planReviewing", { b }) : t("duet.planWriting", { a });
    if (state.value === "alone-a") return t("duet.planAlone", { a, b });
    if (state.value === "stopped") return saved ? t("duet.planKept", { a }) : t("duet.planStopped");
    if (state.value === "agreed") return t("duet.planAgreed", { b });
    if (state.value === "final") return t("duet.planFinal", { a, b });
  }
  if (state.value === "decide") return t("duet.decide");
  if (state.value === "thinking") return round > 1 ? t("duet.reviewing", { b }) : t("duet.thinking");
  if (state.value === "alone-a") return t(round > 1 ? "duet.noReview" : "duet.alone", { who: a, other: b });
  if (state.value === "alone-b") return t("duet.alone", { who: b, other: a });
  return t(state.value === "final" ? "duet.final" : state.value === "agreed" ? "duet.agreed" : "duet.stopped", { a, b });
});
</script>

<template>
  <section class="border-2 border-ink bg-white text-[0.95rem]" :aria-label="t('duet.label')">
    <div class="flex items-start gap-2.5 px-3 py-2.5" role="status">
      <SignIcon :sign="thinking ? 'safe' : state === 'final' || state === 'agreed' ? 'ok' : 'warn'" :size="24" class="shrink-0" />
      <p class="min-w-0 flex-1 font-bold">{{ title }}</p>
    </div>
    <ul v-if="thinking" class="border-t-2 border-ink px-3 py-2">
      <li v-for="who in duet.round > 1 ? (['b'] as const) : (['a', 'b'] as const)" :key="who" class="flex items-center gap-2.5 py-1">
        <span class="size-2.5 shrink-0" :class="(who === 'a' ? duet.mineDone : duet.theirs !== undefined) ? 'bg-safe' : who === 'b' && duet.plan && !duet.mineDone ? 'border-2 border-ink-2' : 'animate-pulse bg-ink'" aria-hidden="true" />
        <span class="min-w-0 flex-1">
          {{ duet[who] }}: <span class="text-ink-2">{{ (who === "a" ? duet.mineDone : duet.theirs !== undefined) ? t("duet.answered") : who === "b" && duet.plan && !duet.mineDone ? t("duet.waits") : t("duet.working") }}</span>
          <span v-if="who === 'a' && !duet.mineDone && step" class="block truncate font-mono text-[0.78rem] text-ink-2">{{ step }}</span>
        </span>
      </li>
    </ul>
    <details v-else-if="mine || theirs || errors.length" :open="unfolded" class="border-t-2 border-ink">
      <summary class="flex min-h-11 cursor-pointer items-center px-3 font-bold underline underline-offset-4">{{ t("duet.see") }}</summary>
      <div class="flex flex-col gap-4 px-3 pb-3">
        <div v-if="mine || errors.length">
          <h3 class="sign text-[1.05rem]">{{ t("duet.said", { who: duet.a }) }}</h3>
          <Prose v-if="mine" :text="mine" />
          <p v-for="(message, i) in errors" :key="i" class="break-words font-bold text-stop">{{ message }}</p>
        </div>
        <div v-if="theirs">
          <h3 class="sign text-[1.05rem]">{{ t("duet.said", { who: duet.b }) }}</h3>
          <Prose :text="theirs" />
        </div>
      </div>
    </details>
  </section>
</template>
