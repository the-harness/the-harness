<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Dropdown, SelectBox. Adaptation: conversation-owned agent menu with asynchronous discovery, composition-safe dismissal and focus handoff. -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuItemIndicator,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from "reka-ui";
import type { SessionId } from "@harness/session-manager/types";
import { useOptionalService } from "@harness/ui-di";
import AgentPresetIcon from "./AgentPresetIcon.vue";
import { UiAgentPresetService } from "./index.ts";
import { bindHeaderPresetIcon } from "./presetTransition.ts";

const props = defineProps<{ readonly sessionId?: SessionId }>();

const agentPresetService = useOptionalService(UiAgentPresetService);
const activeAgentPreset = computed(() =>
  props.sessionId ? agentPresetService?.forSession(props.sessionId) : undefined,
);
const presets = computed(
  () => activeAgentPreset.value?.presets.value ?? agentPresetService?.presets.value ?? [],
);
const selectedPreset = computed(
  () => activeAgentPreset.value?.selectedPreset.value ?? agentPresetService?.selectedPreset.value,
);
const isPresetLocked = computed(() => activeAgentPreset.value?.isPresetLocked.value ?? false);
const presetId = computed({
  get: () => activeAgentPreset.value?.preset.value ?? agentPresetService?.preset.value ?? "",
  set: (value: string) => {
    if (activeAgentPreset.value) activeAgentPreset.value.preset.value = value;
    else if (agentPresetService) agentPresetService.preset.value = value;
  },
});

const presetTriggerIcon = ref<HTMLElement>();
const presetMenuOpen = ref(false);
let ownerChanged = false;

watch(
  () => props.sessionId,
  (id, _, onCleanup) => {
    if (presetMenuOpen.value) ownerChanged = true;
    presetMenuOpen.value = false;
    if (id) onCleanup(bindHeaderPresetIcon(id, presetTriggerIcon));
  },
  { immediate: true },
);

function closeAutoFocus(event: Event) {
  if (ownerChanged) event.preventDefault();
  ownerChanged = false;
}

function escapeKeyDown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) event.preventDefault();
}
</script>

<template>
  <div v-if="agentPresetService && !isPresetLocked" class="preset-selector">
    <DropdownMenuRoot
      v-model:open="presetMenuOpen"
      :modal="false"
    >
      <DropdownMenuTrigger as-child>
        <button
          type="button"
          class="menu-trigger preset-trigger"
          aria-label="Select agent preset"
          :title="selectedPreset?.name ?? 'No agent presets available'"
        >
          <span ref="presetTriggerIcon" class="inline-flex shrink-0" aria-hidden="true">
            <AgentPresetIcon :icon="selectedPreset?.icon" />
          </span>
          <span class="preset-trigger-name">{{ selectedPreset?.name ?? "No preset" }}</span>
          <span class="i-codicon-chevron-down model-picker-chevron" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuPortal>
        <DropdownMenuContent
          class="popup-menu preset-menu"
          aria-label="Agent presets"
          aria-labelledby=""
          side="top"
          align="start"
          :side-offset="5"
          :collision-padding="8"
          :avoid-collisions="true"
          @close-auto-focus="closeAutoFocus"
          @escape-key-down="escapeKeyDown"
        >
          <DropdownMenuRadioGroup v-model="presetId">
            <DropdownMenuRadioItem
              v-for="item in presets"
              :key="item.id"
              :value="item.id"
              :text-value="item.name"
              :aria-label="item.name"
              :aria-description="item.description"
              class="menu-item preset-item"
            >
              <span class="preset-icon" aria-hidden="true">
                <AgentPresetIcon :icon="item.icon" />
              </span>
              <span class="preset-copy">
                <span class="preset-name">{{ item.name }}</span>
                <span v-if="item.description" class="preset-description">{{ item.description }}</span>
              </span>
              <span class="preset-check" aria-hidden="true">
                <DropdownMenuItemIndicator class="i-codicon-check" />
              </span>
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuItem v-if="presets.length === 0" class="menu-item" disabled>
            {{ loadingPresets ? "Loading agent presets…" : "No agent presets available" }}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenuPortal>
    </DropdownMenuRoot>
  </div>
  <slot />
</template>

<style scoped>
.preset-selector {
  display: flex;
  margin-bottom: 4px;
  min-width: 0;
}

.preset-trigger {
  min-width: 0;
  max-width: 100%;
}

.preset-trigger-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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

.preset-icon,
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
