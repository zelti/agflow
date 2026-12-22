<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import TopBar from "../components/TopBar.vue";
import Icon from "../components/Icon.vue";
import SignIcon from "../components/SignIcon.vue";
import { t, locale, setLocale, type Locale } from "../i18n.ts";
import { usePanel } from "../stores/panel.ts";
import { pushState, enablePush, disablePush, type PushState } from "../push.ts";
import { api } from "../api.ts";
import { MODEL_PRESETS, presetBody } from "../models.ts";

/** config.json "review": automatic review of workers' PRs, and who reviews ("" = the other company). */
interface ReviewConfig {
  auto?: boolean;
  rounds?: number;
  user?: "always" | "ui" | "never";
  agent?: string;
  model?: string;
}
const review = ref<ReviewConfig>();
const reviewWho = ref("");
const reviewSaved = ref(false);
const reviewError = ref("");
async function loadReview() {
  try {
    review.value = await api.get<ReviewConfig>("/config/review");
    reviewWho.value = review.value.agent && review.value.model ? `${review.value.agent}:${review.value.model}` : "";
  } catch (e) {
    reviewError.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  }
}
async function saveReview(change: Partial<ReviewConfig>) {
  reviewSaved.value = false;
  reviewError.value = "";
  const next: ReviewConfig = { ...review.value, ...change };
  if (!next.agent || !next.model) {
    delete next.agent;
    delete next.model;
  }
  try {
    review.value = await api.put<ReviewConfig>("/config/review", next);
    reviewSaved.value = true;
  } catch (e) {
    reviewError.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  }
}
function pickReviewer() {
  const body = presetBody(reviewWho.value);
  void saveReview({ agent: body.agent, model: body.model });
}

const panel = usePanel();
const router = useRouter();
const push = ref<PushState>();
const busy = ref(false);
const error = ref("");

onMounted(async () => {
  void loadReview();
  push.value = await pushState().catch(() => "unsupported" as const);
});

async function toggle() {
  busy.value = true;
  error.value = "";
  try {
    push.value = push.value === "on" ? await disablePush() : await enablePush();
  } catch (e) {
    error.value = t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    busy.value = false;
  }
}

async function logout() {
  await panel.logout();
  await router.replace("/login");
}

const languages: { value: Locale; label: string }[] = [
  { value: "es", label: "Español" },
  { value: "en", label: "English" },
];
</script>

<template>
  <TopBar back="/" :title="t('settings.title')" />
  <main class="mx-auto max-w-xl px-3 pb-12 pt-5 sm:px-4">
    <fieldset class="mb-8">
      <legend class="sign mb-2 text-[1.4rem]">{{ t("settings.language") }}</legend>
      <div class="grid grid-cols-2 border-2 border-ink">
        <label
          v-for="lang in languages"
          :key="lang.value"
          class="flex min-h-12 cursor-pointer items-center justify-center font-bold first:border-r-2 first:border-ink has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-ink"
          :class="locale === lang.value ? 'bg-ink text-plate' : 'bg-plate hover:bg-plate-2'"
        >
          <input type="radio" name="lang" class="sr-only" :value="lang.value" :checked="locale === lang.value" @change="setLocale(lang.value)" />
          {{ lang.label }}
        </label>
      </div>
    </fieldset>

    <section class="mb-8" aria-labelledby="push-h">
      <h2 id="push-h" class="sign mb-1 text-[1.4rem]">{{ t("settings.push") }}</h2>
      <p class="mb-3 max-w-prose text-ink-2">{{ t("settings.pushHint") }}</p>
      <p v-if="push === 'unsupported' || push === 'denied'" class="flex items-start gap-2.5 border-2 border-ink bg-white p-3">
        <SignIcon sign="warn" :size="24" />
        {{ push === "unsupported" ? t("settings.pushUnsupported") : t("settings.pushDenied") }}
      </p>
      <template v-else-if="push">
        <p v-if="push === 'on'" class="mb-3 flex items-center gap-2.5 font-bold"><SignIcon sign="ok" :size="22" /> {{ t("settings.pushActive") }}</p>
        <button class="btn" :class="push === 'on' ? 'btn-line' : 'btn-ink'" :disabled="busy" @click="toggle">
          <Icon name="bell" /> {{ push === "on" ? t("settings.pushOff") : t("settings.pushOn") }}
        </button>
      </template>
      <p v-if="error" role="alert" class="mt-3 font-bold text-stop">{{ error }}</p>
    </section>

    <section class="mb-8" aria-labelledby="review-h">
      <h2 id="review-h" class="sign mb-1 text-[1.4rem]">{{ t("settings.review") }}</h2>
      <p class="mb-3 max-w-prose text-ink-2">{{ t("settings.reviewHint") }}</p>
      <template v-if="review">
        <fieldset class="mb-4">
          <legend class="mb-1 font-bold">{{ t("settings.reviewAuto") }}</legend>
          <div class="grid grid-cols-2 border-2 border-ink">
            <label
              v-for="opt in [{ value: true, label: t('settings.reviewOn') }, { value: false, label: t('settings.reviewOff') }]"
              :key="String(opt.value)"
              class="flex min-h-12 cursor-pointer items-center justify-center px-2 text-center font-bold leading-tight first:border-r-2 first:border-ink has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-ink"
              :class="(review.auto ?? true) === opt.value ? 'bg-ink text-plate' : 'bg-plate hover:bg-plate-2'"
            >
              <input type="radio" name="review-auto" class="sr-only" :checked="(review.auto ?? true) === opt.value" @change="saveReview({ auto: opt.value })" />
              {{ opt.label }}
            </label>
          </div>
        </fieldset>
        <label for="review-who" class="mb-1 block font-bold">{{ t("settings.reviewWho") }}</label>
        <select id="review-who" v-model="reviewWho" class="field mb-4 min-h-11 w-full py-1.5" @change="pickReviewer">
          <option value="">{{ t("settings.reviewSuggested") }}</option>
          <option v-for="p in MODEL_PRESETS.filter((p) => p.value)" :key="p.value" :value="p.value">{{ p.label }}</option>
        </select>
        <label for="review-rounds" class="mb-1 block font-bold">{{ t("settings.reviewRounds") }}</label>
        <select id="review-rounds" class="field min-h-11 w-24 py-1.5" :value="review.rounds ?? 2" @change="saveReview({ rounds: Number(($event.target as HTMLSelectElement).value) })">
          <option v-for="n in [1, 2, 3]" :key="n" :value="n">{{ n }}</option>
        </select>
        <fieldset class="mt-5">
          <legend class="mb-1 font-bold">{{ t("settings.reviewUser") }}</legend>
          <p class="mb-2 max-w-prose text-[0.92rem] text-ink-2">{{ t("settings.reviewUserHint") }}</p>
          <div class="grid grid-cols-3 border-2 border-ink">
            <label
              v-for="opt in (['always', 'ui', 'never'] as const)"
              :key="opt"
              class="flex min-h-12 cursor-pointer items-center justify-center border-ink px-2 text-center font-bold leading-tight not-last:border-r-2 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-ink"
              :class="(review.user ?? 'ui') === opt ? 'bg-ink text-plate' : 'bg-plate hover:bg-plate-2'"
            >
              <input type="radio" name="review-user" class="sr-only" :checked="(review.user ?? 'ui') === opt" @change="saveReview({ user: opt })" />
              {{ t(`settings.reviewUser.${opt}`) }}
            </label>
          </div>
        </fieldset>
      </template>
      <p v-if="reviewSaved" role="status" class="mt-3 flex items-center gap-2 font-bold"><SignIcon sign="ok" :size="20" /> {{ t("settings.saved") }}</p>
      <p v-if="reviewError" role="alert" class="mt-3 font-bold text-stop">{{ reviewError }}</p>
    </section>

    <button class="btn btn-line w-full" @click="logout"><Icon name="logout" /> {{ t("settings.logout") }}</button>
  </main>
</template>
