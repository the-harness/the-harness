<script setup lang="ts">
import { onMounted, ref } from "vue";
import { Button, Switch } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import type { SearchMessageType } from "../types.ts";
import { UiSessionSearchService } from "../ui/index.ts";

const searchService = useService(UiSessionSearchService);
const config = searchService.config;
const rebuilding = searchService.rebuilding;
const error = ref("");

const LAYER_META: readonly {
  readonly type: SearchMessageType;
  readonly label: string;
  readonly description: string;
}[] = [
  { type: "user", label: "User messages", description: "Index prompts and user turns." },
  { type: "assistant", label: "Assistant replies", description: "Index assistant text responses." },
  { type: "tool_call", label: "Tool calls", description: "Index invoked tool names and arguments." },
  { type: "tool_result", label: "Tool outputs", description: "Index tool execution results (large volume)." },
  { type: "reasoning", label: "Reasoning", description: "Index thinking blocks (excluded from search by default)." },
];

onMounted(() => {
  void run(() => searchService.loadConfig());
});

async function run(operation: () => Promise<unknown>): Promise<void> {
  error.value = "";
  try {
    await operation();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  }
}

function toggleLayer(type: SearchMessageType, enabled: boolean): void {
  void run(() => searchService.updateConfig({ [type]: { enabled } }));
}

function updateMaxChars(type: SearchMessageType, event: Event): void {
  const input = event.target as HTMLInputElement;
  const value = input.valueAsNumber;
  const saved = config.value?.[type].maxChars;
  if (saved === undefined) return;
  if (!Number.isInteger(value) || value < 0 || value > 200_000) {
    input.value = String(saved);
    error.value = "Max chars must be a whole number between 0 and 200000.";
    return;
  }
  void run(async () => {
    try {
      await searchService.updateConfig({ [type]: { maxChars: value } });
    } catch (cause) {
      input.value = String(saved);
      throw cause;
    }
  });
}
</script>

<template>
  <div class="flex flex-col gap-3 text-[13px] text-[var(--vscode-foreground)]">
    <p class="m-0 text-[12px] text-[var(--vscode-descriptionForeground)]">
      Configure which conversation message layers are indexed into SQLite FTS5 and their per-message truncation limits.
    </p>
    <p v-if="error" role="alert" class="m-0 text-[var(--error-fg)]">{{ error }}</p>

    <div v-if="config" class="flex flex-col gap-2">
      <div
        v-for="item in LAYER_META"
        :key="item.type"
        class="flex items-center justify-between gap-4 py-1.5 border-b border-[var(--vscode-widget-border,transparent)]"
      >
        <div class="min-w-0">
          <div class="font-medium">{{ item.label }}</div>
          <div class="text-[12px] text-[var(--vscode-descriptionForeground)]">
            {{ item.description }}
          </div>
        </div>
        <div class="flex items-center gap-3 shrink-0">
          <label class="flex items-center gap-1.5 text-[12px] text-[var(--vscode-descriptionForeground)]">
            <span>Max chars</span>
            <input
              type="number"
              min="0"
              max="200000"
              step="1"
              :aria-label="`${item.label} maximum indexed characters`"
              :value="config[item.type].maxChars"
              :disabled="!config[item.type].enabled"
              class="w-[84px] h-[24px] px-1.5 text-[12px] rounded-[2px] bg-[var(--vscode-input-background)] text-[var(--vscode-input-foreground)] border border-[var(--vscode-input-border,transparent)] outline-none focus:border-[var(--vscode-focusBorder)] disabled:opacity-50"
              @change="updateMaxChars(item.type, $event)"
            />
          </label>
          <Switch
            :model-value="config[item.type].enabled"
            :aria-label="`Enable ${item.label} indexing`"
            @update:model-value="toggleLayer(item.type, $event)"
          />
        </div>
      </div>
    </div>

    <div class="flex items-center gap-2 pt-1">
      <Button
        variant="secondary"
        :disabled="rebuilding"
        @click="run(() => searchService.rebuildIndex())"
      >
        {{ rebuilding ? "Rebuilding Search Index…" : "Rebuild Search Index" }}
      </Button>
    </div>
  </div>
</template>
