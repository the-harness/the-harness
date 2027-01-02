<script setup lang="ts">
import { UiConfigService } from "@harness/config/ui";
import { Switch } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { TelemetryEnabledField } from "../types.ts";

const config = useService(UiConfigService);
const telemetryEnabled = config.use(TelemetryEnabledField);
</script>

<template>
  <label class="setting">
    <strong>Anonymous launch telemetry</strong>
    <span>
      Send an anonymous launch snapshot (hashed instance ID, entry, commit, OS, arch, locale) via
      encrypted Nostr relays. Never collects code, paths, prompts, or PII. Honors
      <code>DO_NOT_TRACK=1</code> and <code>HARNESS_TELEMETRY_DISABLED=1</code>.
    </span>
    <Switch v-model="telemetryEnabled" aria-label="Anonymous launch telemetry" />
  </label>
</template>
