<script setup lang="ts">
// The model choices of a <select>, grouped by the quota pool they spend (each model at each of its levels).
import { MODEL_GROUPS, presetShort } from "../models.ts";
import { t } from "../i18n.ts";
</script>

<template>
  <optgroup v-for="group in MODEL_GROUPS" :key="group.pool" :label="t(`pool.${group.pool}`)">
    <option v-for="p in group.presets" :key="p.value" :value="p.value">{{ presetShort(p, (level) => t(`level.${level}`)) }}</option>
  </optgroup>
</template>
