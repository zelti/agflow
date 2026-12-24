<script setup lang="ts">
// What stands before the terminal and the files: off, no phone registered, or locked until the passkey.
import { ref } from "vue";
import { RouterLink } from "vue-router";
import Icon from "./Icon.vue";
import SignIcon from "./SignIcon.vue";
import { passkeysSupported, unlockWithPasskey, type TerminalState } from "../passkey.ts";
import { t } from "../i18n.ts";

defineProps<{ state?: TerminalState; title: string; intro?: string }>();
const emit = defineEmits<{ unlocked: [] }>();

const unlocking = ref(false);
const error = ref("");
async function unlock() {
  unlocking.value = true;
  error.value = "";
  try {
    await unlockWithPasskey();
    emit("unlocked");
  } catch (e) {
    error.value = e instanceof Error && e.name === "NotAllowedError" ? t("terminal.cancelled") : t("error.generic", { message: e instanceof Error ? e.message : String(e) });
  } finally {
    unlocking.value = false;
  }
}
</script>

<template>
  <p v-if="!state" class="text-ink-2">{{ t("terminal.loading") }}</p>
  <template v-else>
    <p v-if="intro" class="mb-3">{{ intro }}</p>
    <div v-if="!state.enabled" class="flex flex-col gap-3 border-2 border-ink bg-white p-4">
      <p class="font-bold">{{ t("terminal.off") }}</p>
      <p class="text-ink-2">{{ t("terminal.offHint") }}</p>
      <code class="bg-plate-2 px-2 py-1 font-mono">agflow terminal enable</code>
    </div>
    <div v-else-if="!state.passkeys" class="flex flex-col gap-3 border-2 border-ink bg-white p-4">
      <p class="font-bold">{{ t("terminal.noPasskey") }}</p>
      <p class="text-ink-2">{{ t("terminal.noPasskeyHint") }}</p>
      <RouterLink to="/settings" class="btn btn-ink self-start"><Icon name="settings" /> {{ t("nav.settings") }}</RouterLink>
    </div>
    <div v-else class="flex flex-col gap-3 border-2 border-ink bg-white p-4">
      <p class="flex items-center gap-2.5 font-bold"><SignIcon sign="must" :size="24" /> {{ title }}</p>
      <p class="text-ink-2">{{ t("terminal.lockedHint") }}</p>
      <button class="btn btn-ink self-start" :disabled="unlocking || !passkeysSupported()" @click="unlock">
        <Icon name="check" /> {{ unlocking ? t("terminal.unlocking") : t("terminal.unlock") }}
      </button>
      <p v-if="!passkeysSupported()" class="text-[0.9rem] text-stop">{{ t("terminal.unsupported") }}</p>
    </div>
  </template>
  <p v-if="error" role="alert" class="mt-3 font-bold text-stop">{{ error }}</p>
</template>
