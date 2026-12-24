<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: SelectBox, Dropdown. Adaptation: session-bound agent mode menu with truncating composer trigger and focus-preserving owner dismissal. -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  DropdownMenuContent,
  DropdownMenuItemIndicator,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from "reka-ui";
import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { RpcClientService } from "@harness/rpc";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import type { SessionId } from "@harness/session-manager/types";
import { StateSyncClientService } from "@harness/state-sync";
import { useOptionalService } from "@harness/ui-di";
import { AcpModeRpcContract, AcpModeStateSyncContract } from "../contract.ts";
import { AcpModeField } from "../types.ts";

const props = defineProps<{ readonly sessionId?: SessionId }>();

const agentPresetService = useOptionalService(UiAgentPresetService);
const rpcClient = useOptionalService(RpcClientService);
const digests = useOptionalService(UiSessionDigestService);
const modesState = useOptionalService(StateSyncClientService)?.use(AcpModeStateSyncContract).modes;

const activeAgentPreset = computed(() =>
  props.sessionId ? agentPresetService?.forSession(props.sessionId) : undefined,
);
const selectedPreset = computed(
  () => activeAgentPreset.value?.selectedPreset.value ?? agentPresetService?.selectedPreset.value,
);
const presetModes = computed(() => {
  const id = selectedPreset.value?.id;
  return id ? modesState?.value?.[id] : undefined;
});
const acpModes = computed(() => presetModes.value?.modes ?? []);
const acpModeId = computed({
  get: () => {
    const saved = props.sessionId ? digests?.get(props.sessionId).get(AcpModeField) : undefined;
    if (saved && acpModes.value.some((m) => m.id === saved)) return saved;
    return acpModes.value.find((mode) => mode.id === presetModes.value?.defaultModeId)?.id ??
      acpModes.value[0]?.id ?? "";
  },
  set: (value: string) => {
    if (!props.sessionId || !rpcClient) return;
    void rpcClient
      .use(AcpModeRpcContract)
      .setMode({ sessionId: props.sessionId, mode: value })
      .catch(() => undefined);
  },
});
const selectedAcpMode = computed(() => acpModes.value.find((m) => m.id === acpModeId.value));
const open = ref(false);
let ownerChanged = false;
watch([() => props.sessionId, () => selectedPreset.value?.id], () => {
  if (open.value) ownerChanged = true;
  open.value = false;
}, { flush: "sync" });
function closeAutoFocus(event: Event) {
  if (ownerChanged) event.preventDefault();
  ownerChanged = false;
}

function escapeKeyDown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) event.preventDefault();
}
</script>

<template>
  <DropdownMenuRoot v-if="acpModes.length > 0" v-model:open="open" :modal="false">
    <DropdownMenuTrigger as-child>
      <button
        type="button"
        class="menu-trigger model-picker-trigger"
        aria-label="Select agent mode"
        :title="[selectedAcpMode?.name, selectedAcpMode?.description].filter(Boolean).join(' — ') || 'Mode'"
      >
        <span class="model-picker-name">{{ selectedAcpMode?.name ?? acpModeId }}</span>
        <span class="i-codicon-chevron-down model-picker-chevron" aria-hidden="true" />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent
        class="popup-menu preset-menu"
        side="top"
        align="start"
        :side-offset="5"
        aria-label="Agent modes"
        aria-labelledby=""
        @close-auto-focus="closeAutoFocus"
        @escape-key-down="escapeKeyDown"
      >
        <DropdownMenuRadioGroup
          :model-value="acpModeId"
          @update:model-value="acpModeId = String($event)"
        >
          <DropdownMenuRadioItem
            v-for="mode in acpModes"
            :key="mode.id"
            class="menu-item preset-item"
            :value="mode.id"
            :text-value="mode.name"
            :aria-label="mode.name"
            :aria-description="mode.description"
          >
            <span class="preset-copy">
              <span class="preset-name">{{ mode.name }}</span>
              <span v-if="mode.description" class="preset-description">{{ mode.description }}</span>
            </span>
            <span class="preset-check" aria-hidden="true">
              <DropdownMenuItemIndicator class="i-codicon-check" />
            </span>
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
  <slot />
</template>

<style scoped>
.model-picker-trigger {
  min-width: 0;
  max-width: 100%;
}
.model-picker-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.model-picker-chevron {
  flex-shrink: 0;
}

:global(.preset-menu) {
  width: 288px;
  min-width: 0;
  max-width: calc(100vw - 16px);
  max-height: min(60vh, var(--reka-dropdown-menu-content-available-height));
}

.preset-item {
  height: auto;
  align-items: flex-start;
  padding: 8px;
}

.preset-check {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 18px;
}

.preset-copy {
  min-width: 0;
  flex: 1;
}

.preset-name,
.preset-description {
  display: block;
  overflow-wrap: anywhere;
  line-height: 18px;
}

.preset-description {
  margin-top: 2px;
  color: var(--muted);
  font-size: 11px;
  line-height: 16px;
}
</style>
