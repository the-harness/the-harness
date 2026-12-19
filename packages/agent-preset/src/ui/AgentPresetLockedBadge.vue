<script setup lang="ts">
import { computed, inject, nextTick, ref, watch } from "vue";
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from "reka-ui";
import { ChatComposerOverflowKey } from "@harness/chat-composer/ui";
import type { SessionId } from "@harness/session-manager/types";
import { useOptionalService } from "@harness/ui-di";
import AgentPresetIcon from "./AgentPresetIcon.vue";
import { UiAgentPresetService } from "./index.ts";
import { getHeaderPresetIconRect } from "./presetTransition.ts";

const props = defineProps<{ readonly sessionId?: SessionId }>();

const agentPresetService = useOptionalService(UiAgentPresetService);
const allowOverflow = inject(ChatComposerOverflowKey, undefined);
const activeAgentPreset = computed(() =>
  props.sessionId ? agentPresetService?.forSession(props.sessionId) : undefined,
);
const selectedPreset = computed(
  () => activeAgentPreset.value?.selectedPreset.value ?? agentPresetService?.selectedPreset.value,
);
const isPresetLocked = computed(() => activeAgentPreset.value?.isPresetLocked.value ?? false);
const presetInfoOwner = ref<SessionId>();
const composerPresetIcon = ref<HTMLElement>();
const presetButtonRef = ref<HTMLElement>();
const separatorRef = ref<HTMLElement>();

watch(
  [isPresetLocked, () => props.sessionId],
  async ([locked, id], [wasLocked, previousId], onCleanup) => {
    if (
      !id ||
      !locked ||
      wasLocked ||
      id !== previousId ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const from = getHeaderPresetIconRect(id);
    if (!from?.width) return;

    const animations: Animation[] = [];
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
      if (allowOverflow) allowOverflow.value = false;
      animations.forEach((animation) => animation.cancel());
    });

    await nextTick();
    const icon = composerPresetIcon.value;
    const button = presetButtonRef.value;
    const sep = separatorRef.value;
    const to = icon?.getBoundingClientRect();
    const buttonWidth = button?.getBoundingClientRect().width ?? 0;
    if (cancelled || !icon || !to?.width) return;

    if (allowOverflow) allowOverflow.value = true;
    const timing: KeyframeAnimationOptions = {
      duration: 260,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    };

    animations.push(
      icon.animate(
        [
          {
            transformOrigin: "top left",
            transform: `translate(${from.x - to.x}px, ${from.y - to.y}px) scale(${from.width / to.width}, ${from.height / to.height})`,
          },
          { transformOrigin: "top left", transform: "none" },
        ],
        timing,
      ),
    );

    if (sep && buttonWidth) {
      const sepStyle = getComputedStyle(sep);
      const baseMarginRight = parseFloat(sepStyle.marginRight) || 0;
      animations.push(
        sep.animate(
          [{ marginRight: `${baseMarginRight - buttonWidth}px` }, { marginRight: `${baseMarginRight}px` }],
          timing,
        ),
        sep.animate(
          [{ opacity: 0 }, { opacity: sepStyle.opacity }],
          { ...timing, duration: 160, delay: 100, fill: "backwards" },
        ),
      );
    }

    await Promise.allSettled(animations.map((animation) => animation.finished));
    if (!cancelled && allowOverflow) allowOverflow.value = false;
  },
  { flush: "sync" },
);
</script>

<template>
  <template v-if="agentPresetService && isPresetLocked && selectedPreset">
    <PopoverRoot
      :key="sessionId"
      :modal="false"
      @update:open="(open) => { if (open) presetInfoOwner = sessionId; }"
    >
      <PopoverTrigger as-child>
        <button
          ref="presetButtonRef"
          class="menu-trigger composer-preset-icon"
          type="button"
          :aria-label="`Agent preset: ${selectedPreset.name}`"
        >
          <span ref="composerPresetIcon" class="composer-preset-glyph" aria-hidden="true">
            <AgentPresetIcon :icon="selectedPreset.icon" />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverPortal>
        <PopoverContent
          class="popup-menu preset-info-popup"
          side="top"
          align="start"
          :side-offset="8"
          :collision-padding="8"
          @close-auto-focus="(event) => { if (presetInfoOwner !== sessionId) event.preventDefault(); }"
        >
          <span class="preset-icon" aria-hidden="true">
            <AgentPresetIcon :icon="selectedPreset.icon" />
          </span>
          <span class="preset-copy">
            <span class="preset-name">{{ selectedPreset.name }}</span>
            <span v-if="selectedPreset.description" class="preset-description">{{
              selectedPreset.description
            }}</span>
          </span>
        </PopoverContent>
      </PopoverPortal>
    </PopoverRoot>
    <span ref="separatorRef" class="composer-preset-separator" aria-hidden="true">x</span>
  </template>
  <slot />
</template>

<style scoped>
:global(.popup-menu.preset-info-popup) {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 288px;
  min-width: 0;
  max-width: calc(100vw - 16px);
  padding: 12px;
}

.preset-icon {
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

.composer-preset-icon {
  align-self: center;
  flex-shrink: 0;
  height: calc(1lh + 8px);
}

.composer-preset-glyph {
  display: inline-flex;
  width: 11px;
  height: 11px;
  font-size: 11px;
}

.composer-preset-glyph > :deep(.agent-preset-icon) {
  width: 100%;
  height: 100%;
}

.composer-preset-separator {
  flex-shrink: 0;
  width: 6px;
  margin-inline: -3px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
  text-align: center;
  opacity: 0.55;
  user-select: none;
  transition: opacity 100ms ease;
}

.composer-preset-icon:is(:hover, :focus-visible, [data-state="open"]) + .composer-preset-separator,
:global(.composer-toolbar .composer-preset-separator:has(+ .model-picker-trigger:is(:hover, [data-state="open"]))) {
  opacity: 0;
}

@container (max-width: 480px) {
  .composer-preset-separator {
    font-size: 10px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .composer-preset-separator {
    transition: none;
  }
}
</style>
