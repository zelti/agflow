<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import TopBar from "../components/TopBar.vue";
import Icon from "../components/Icon.vue";
import SignIcon from "../components/SignIcon.vue";
import { t, locale, setLocale, type Locale } from "../i18n.ts";
import { usePanel } from "../stores/panel.ts";
import { pushState, enablePush, disablePush, type PushState } from "../push.ts";

const panel = usePanel();
const router = useRouter();
const push = ref<PushState>();
const busy = ref(false);
const error = ref("");

onMounted(async () => {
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

    <button class="btn btn-line w-full" @click="logout"><Icon name="logout" /> {{ t("settings.logout") }}</button>
  </main>
</template>
