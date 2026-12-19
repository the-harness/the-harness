<script setup lang="ts">
import { AuthGate } from "@harness/ui-auth";
import App from "./App.vue";
</script>

<template>
  <AuthGate>
    <App />
  </AuthGate>
</template>
