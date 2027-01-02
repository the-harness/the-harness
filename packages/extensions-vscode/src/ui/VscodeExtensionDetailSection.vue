<script setup lang="ts">
import { UiExtensionClient } from "@harness/extensions/ui";
import type { ExtensionInfo } from "@harness/extensions/types";
import { computed, ref, watch } from "vue";
import { Button, Notice } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import VscodeExtensionDetailsView from "./VscodeExtensionDetails.vue";
import {
  VscodeExtensionSource,
  VscodeExtensionsRpc,
  type VscodeExtensionDetails,
} from "../types.ts";

const props = defineProps<{ readonly extension: ExtensionInfo }>();

const extensionClient = useService(UiExtensionClient);
const rpc = extensionClient.rpc.use(VscodeExtensionsRpc);

const vscodeExtensionId = computed(() =>
  props.extension.source instanceof VscodeExtensionSource
    ? props.extension.source.extensionId
    : undefined,
);

const details = ref<VscodeExtensionDetails>();
const loading = ref(false);
const error = ref("");
let loadSequence = 0;

async function loadDetails(id: string): Promise<void> {
  const sequence = ++loadSequence;
  loading.value = true;
  error.value = "";
  try {
    const result = await rpc.getDetails({ id });
    if (sequence === loadSequence) details.value = result;
  } catch (err) {
    if (sequence === loadSequence) {
      error.value = err instanceof Error ? err.message : String(err);
    }
  } finally {
    if (sequence === loadSequence) loading.value = false;
  }
}

watch(
  vscodeExtensionId,
  (id) => {
    details.value = undefined;
    error.value = "";
    if (id) void loadDetails(id);
  },
  { immediate: true },
);
</script>

<template>
  <div v-if="vscodeExtensionId" class="vscode-detail-section">
    <p v-if="loading && !details" class="vscode-detail-loading" role="status">
      Loading extension details…
    </p>
    <Notice v-else-if="error && !details" severity="error" variant="banner" class="vscode-detail-error">
      {{ error }}
      <template #actions>
        <Button @click="loadDetails(vscodeExtensionId)">Retry</Button>
      </template>
    </Notice>
    <VscodeExtensionDetailsView v-else-if="details" :details="details" :installed="extension" />
  </div>
</template>

<style scoped>
.vscode-detail-loading {
  margin: 16px 0 0;
  color: var(--muted);
  font-size: 13px;
}
.vscode-detail-error {
  margin-top: 16px;
}
</style>
