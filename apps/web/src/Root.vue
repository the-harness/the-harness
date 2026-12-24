<script setup lang="ts">
import { AuthGate } from "@harness/ui-auth";
import App from "./App.vue";
import StandaloneBrowserApp from "./StandaloneBrowserApp.vue";

const isStandaloneBrowser =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("mode") === "browser";
</script>

<template>
  <AuthGate>
    <StandaloneBrowserApp v-if="isStandaloneBrowser" />
    <App v-else />
  </AuthGate>
</template>
