<script setup lang="ts">
import { ref } from "vue";
import { useRouter, useRoute } from "vue-router";
import SignIcon from "../components/SignIcon.vue";
import { ApiError } from "../api.ts";
import { t } from "../i18n.ts";
import { usePanel } from "../stores/panel.ts";

const panel = usePanel();
const router = useRouter();
const route = useRoute();
const password = ref("");
const error = ref("");
const locked = ref(false);
const busy = ref(false);

async function submit() {
  if (!password.value) return;
  busy.value = true;
  error.value = "";
  locked.value = false;
  try {
    await panel.login(password.value);
    password.value = "";
    const next = typeof route.query.next === "string" && route.query.next.startsWith("/") ? route.query.next : "/";
    await router.replace(next);
  } catch (e) {
    if (e instanceof ApiError && e.status === 429) {
      locked.value = true;
      error.value = t("login.locked", { min: Math.ceil((e.retryAfterSeconds ?? 900) / 60) });
    } else if (e instanceof ApiError && e.status === 409) error.value = t("login.noPassword");
    else if (e instanceof ApiError && e.status === 401) error.value = t("login.wrong");
    else error.value = t("login.offline");
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <main class="flex min-h-dvh flex-col bg-ink" style="padding-top: env(safe-area-inset-top)">
    <div class="on-dark px-5 pb-6 pt-10 text-plate sm:px-8">
      <div class="mx-auto max-w-sm font-sign text-[3.2rem] font-bold leading-none tracking-tight">agflow</div>
    </div>
    <form class="flex-1 bg-plate px-5 pt-8 sm:px-8" @submit.prevent="submit">
      <div class="mx-auto max-w-sm">
        <div class="mb-6 flex items-center gap-3">
          <SignIcon sign="must" :size="40" />
          <h1 class="sign text-[1.9rem]">{{ t("login.title") }}</h1>
        </div>
        <p v-if="!panel.hasPassword" class="mb-4 border-2 border-ink bg-white p-3 text-[0.95rem]">
          {{ t("login.noPassword") }}
        </p>
        <label for="password" class="mb-1.5 block font-bold">{{ t("login.password") }}</label>
        <input
          id="password"
          v-model="password"
          type="password"
          autocomplete="current-password"
          class="field mb-4 text-[1.1rem]"
          :aria-invalid="error ? 'true' : undefined"
          aria-describedby="login-error"
          autofocus
        />
        <div v-if="error" id="login-error" role="alert" class="mb-4 border-2" :class="locked ? 'border-ink' : 'border-stop'">
          <div v-if="locked" class="hazard h-2" aria-hidden="true" />
          <div class="flex items-start gap-2.5 bg-white p-3 text-[0.95rem]">
            <SignIcon :sign="locked ? 'warn' : 'stop'" :size="24" />
            <span>{{ error }}</span>
          </div>
        </div>
        <button type="submit" class="btn btn-ink w-full" :disabled="busy || !password">{{ t("login.submit") }}</button>
      </div>
    </form>
  </main>
</template>
