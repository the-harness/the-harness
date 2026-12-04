<script setup lang="ts">
import { computed } from "vue";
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
import { AcpModeField } from "@harness/chat-session/types";
import { useOptionalService } from "@harness/ui-di";
import { UiSessionsService } from "@harness/ui-sessions";

const props = defineProps<{ readonly sessionId?: string }>();

const agentPresetService = useOptionalService(UiAgentPresetService);
const sessions = useOptionalService(UiSessionsService);

const current = computed(() =>
  props.sessionId ? sessions?.sessions.value.find(({ id }) => id === props.sessionId) : undefined,
);
const activeAgentPreset = computed(() =>
  props.sessionId ? agentPresetService?.forSession(props.sessionId) : undefined,
);
const selectedPreset = computed(
  () => activeAgentPreset.value?.selectedPreset.value ?? agentPresetService?.selectedPreset.value,
);
const acpModes = computed(() => selectedPreset.value?.modes ?? []);
const acpModeId = computed({
  get: () => {
    const saved = current.value?.meta?.get(AcpModeField);
    if (saved && acpModes.value.some((m) => m.id === saved)) return saved;
    return selectedPreset.value?.defaultModeId ?? acpModes.value[0]?.id ?? "";
  },
  set: (value: string) => {
    const session = current.value;
    if (!session || !sessions) return;
    session.meta.set(AcpModeField, value);
    sessions.commitMeta(session.id);
  },
});
const selectedAcpMode = computed(() => acpModes.value.find((m) => m.id === acpModeId.value));
</script>

<template>
  <DropdownMenuRoot v-if="acpModes.length > 0">
    <DropdownMenuTrigger as-child>
      <button
        type="button"
        class="menu-trigger model-picker-trigger"
        aria-label="Select agent mode"
        :title="selectedAcpMode?.description ?? selectedAcpMode?.name ?? 'Mode'"
      >
        <span class="model-picker-name">{{ selectedAcpMode?.name ?? acpModeId }}</span>
        <span class="i-codicon-chevron-down model-picker-chevron" aria-hidden="true" />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent class="popup-menu preset-menu" side="top" align="start" :side-offset="5">
        <DropdownMenuRadioGroup
          :model-value="acpModeId"
          @update:model-value="acpModeId = String($event)"
        >
          <DropdownMenuRadioItem
            v-for="mode in acpModes"
            :key="mode.id"
            class="menu-item preset-item"
            :value="mode.id"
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

.preset-item[data-highlighted] .preset-description {
  color: inherit;
}
</style>
