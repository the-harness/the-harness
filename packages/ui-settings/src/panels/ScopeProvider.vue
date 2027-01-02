<script setup lang="ts">
import type { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";

const props = defineProps<{ scope: Scope }>();
provideScope(props.scope);
</script>

<template>
  <slot />
</template>
