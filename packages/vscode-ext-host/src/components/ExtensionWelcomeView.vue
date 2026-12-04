<script setup lang="ts">
import { computed } from "vue";
import { useService } from "@harness/ui-di";
import { ExtensionHostClientService } from "../client.ts";

const props = defineProps<{ viewId: string }>();
const extHost = useService(ExtensionHostClientService);

type WelcomeSegment =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "command"; readonly label: string; readonly command: string };

function parseLine(line: string): WelcomeSegment[] {
  const segments: WelcomeSegment[] = [];
  const pattern = /\[([^\]]+)\]\(command:([^)\s]+)\)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(line)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ kind: "text", text: line.slice(lastIndex, match.index) });
    }
    segments.push({ kind: "command", label: match[1]!, command: match[2]! });
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < line.length) {
    segments.push({ kind: "text", text: line.slice(lastIndex) });
  }
  return segments;
}

const entries = computed(() =>
  extHost.viewsWelcome
    .filter((entry) => entry.view === props.viewId && extHost.evaluateWhen(entry.when, { view: props.viewId }))
    .map((entry) =>
      entry.contents
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map(parseLine),
    ),
);
</script>

<template>
  <div v-if="entries.length" class="ext-welcome-view">
    <div v-for="(lines, entryIndex) in entries" :key="entryIndex" class="ext-welcome-entry">
      <p v-for="(segments, lineIndex) in lines" :key="lineIndex" class="ext-welcome-line">
        <template v-for="(seg, segIndex) in segments" :key="segIndex">
          <button
            v-if="seg.kind === 'command'"
            type="button"
            class="ext-welcome-button"
            @click="void extHost.executeCommand(seg.command)"
          >
            {{ seg.label }}
          </button>
          <span v-else>{{ seg.text }}</span>
        </template>
      </p>
    </div>
  </div>
</template>

<style scoped>
.ext-welcome-view {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  font-size: 13px;
  color: var(--vscode-foreground, #cccccc);
}

.ext-welcome-entry {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ext-welcome-line {
  margin: 0;
  line-height: 1.45;
}

.ext-welcome-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px 12px;
  border: 0;
  border-radius: 2px;
  background: var(--vscode-button-background, #007acc);
  color: var(--vscode-button-foreground, #ffffff);
  font-size: 12px;
  cursor: pointer;
}

.ext-welcome-button:hover {
  background: var(--vscode-button-hoverBackground, #0062a3);
}
</style>
