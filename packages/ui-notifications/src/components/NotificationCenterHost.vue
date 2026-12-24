<script setup lang="ts">
import { computed } from "vue";
import { useScope } from "@harness/ui-di";
import { UiNotificationService } from "../index.ts";
import NotificationCenter from "./NotificationCenter.vue";

const scope = useScope();
const owner = computed(() => ({
  notifications: scope.get(UiNotificationService),
  key: Symbol(),
}));
</script>

<template>
  <NotificationCenter :key="owner.key" :notifications="owner.notifications" />
</template>
