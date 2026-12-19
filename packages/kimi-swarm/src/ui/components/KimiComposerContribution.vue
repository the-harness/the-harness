<script setup lang="ts">
import type { SessionId } from "@harness/session-manager/types";
import KimiComposerBadges from "./KimiComposerBadges.vue";

defineProps<{
  sessionId?: SessionId;
}>();
</script>

<template>
  <KimiComposerBadges :session-id="sessionId" />
  <slot />
</template>
