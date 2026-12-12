<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Button. Adaptation: standalone welcome commands are buttons and sentence commands retain inline link styling. -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { Notice } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { ExtensionHostClientService } from "../client.ts";

const props = defineProps<{ viewId: string }>();
const extHost = useService(ExtensionHostClientService);
const error = ref<string>();
const pending = ref(new Set<string>());

function commandKey(command: string, args: readonly unknown[]) {
  return JSON.stringify([command, args]);
}

async function runCommand(command: string, args: readonly unknown[]) {
  const key = commandKey(command, args);
  if (pending.value.has(key)) return;
  pending.value.add(key);
  try {
    await extHost.executeCommand(command, ...args);
    error.value = undefined;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    pending.value.delete(key);
  }
}

type WelcomeSegment =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "link"; readonly label: string; readonly href: string; readonly title?: string }
  | { readonly kind: "command"; readonly label: string; readonly command: string; readonly args: readonly unknown[]; readonly title?: string };

function parseLine(line: string): WelcomeSegment[] {
  const segments: WelcomeSegment[] = [];
  const pattern = /\[([^\]]+)\]\((command:[^)\s]+|https?:\/\/[^)\s]+)(?: (["'])(.*?)\3)?\)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(line)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ kind: "text", text: line.slice(lastIndex, match.index) });
    }
    if (!match[2]!.startsWith("command:")) {
      segments.push({ kind: "link", label: match[1]!, href: match[2]!, title: match[4] });
      lastIndex = pattern.lastIndex;
      continue;
    }
    const [command, query] = match[2]!.slice("command:".length).split("?", 2);
    let args: unknown = [];
    try {
      if (query) args = JSON.parse(decodeURIComponent(query));
    } catch {
      args = undefined;
    }
    if (!Array.isArray(args)) {
      segments.push({ kind: "text", text: match[0] });
    } else {
      segments.push({ kind: "command", label: match[1]!, command: command!, args, title: match[4] });
    }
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
            :class="segments.length === 1 ? 'ext-welcome-button' : 'ext-welcome-command-link'"
            :role="segments.length === 1 ? undefined : 'link'"
            :title="seg.title"
            :disabled="pending.has(commandKey(seg.command, seg.args))"
            @click="runCommand(seg.command, seg.args)"
          >
            {{ seg.label }}
          </button>
          <a v-else-if="seg.kind === 'link'" :href="seg.href" :title="seg.title" target="_blank" rel="noopener noreferrer">{{ seg.label }}</a>
          <span v-else>{{ seg.text }}</span>
        </template>
      </p>
    </div>
    <Notice v-if="error" severity="error">{{ error }}</Notice>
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
  overflow-wrap: anywhere;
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

.ext-welcome-button:hover:not(:disabled) {
  background: var(--vscode-button-hoverBackground, #0062a3);
}
.ext-welcome-command-link {
  border: 0;
  background: transparent;
  padding: 0;
  font: inherit;
  color: var(--vscode-textLink-foreground, var(--accent));
  cursor: pointer;
}
.ext-welcome-command-link:hover {
  text-decoration: underline;
}
.ext-welcome-button:disabled,
.ext-welcome-command-link:disabled {
  opacity: 0.4;
  cursor: default;
}
.ext-welcome-command-link:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: 1px;
}
</style>
