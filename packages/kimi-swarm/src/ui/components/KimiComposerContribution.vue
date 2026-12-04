<script setup lang="ts">
import KimiComposerBadges from "./KimiComposerBadges.vue";

defineProps<{
  sessionId?: string;
}>();
</script>

<template>
  <KimiComposerBadges :session-id="sessionId" />
  <slot />
</template>
