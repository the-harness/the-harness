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
  const pattern = /\[([^\]]+)\]\((command:[^)\s]+|https?:\/\/[^)\s]+)(?:\s+(["'])(.*?)\3)?\)/g;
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
    const rawCommand = match[2]!.slice("command:".length);
    const qIndex = rawCommand.indexOf("?");
    const command = qIndex === -1 ? rawCommand : rawCommand.slice(0, qIndex);
    const query = qIndex === -1 ? undefined : rawCommand.slice(qIndex + 1);
    let args: readonly unknown[] = [];
    if (query !== undefined && query.length > 0) {
      let decoded = query;
      try {
        decoded = decodeURIComponent(query);
      } catch {
        decoded = query;
      }
      try {
        const parsed: unknown = JSON.parse(decoded);
        args = Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        args = [decoded];
      }
    }
    segments.push({ kind: "command", label: match[1]!, command, args, title: match[4] });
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
      <p
        v-for="(segments, lineIndex) in lines"
        :key="lineIndex"
        :class="
          segments.length === 1 && segments[0]?.kind === 'command'
            ? 'ext-welcome-button-container'
            : 'ext-welcome-line'
        "
      >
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
          <a v-else-if="seg.kind === 'link'" class="ext-welcome-link" :href="seg.href" :title="seg.title" target="_blank" rel="noopener noreferrer">{{ seg.label }}</a>
          <span v-else>{{ seg.text }}</span>
        </template>
      </p>
    </div>
    <Notice v-if="error" severity="error">{{ error }}</Notice>
  </div>
  <slot v-else />
</template>

<style scoped>
.ext-welcome-view {
  display: flex;
  flex-direction: column;
  padding: 0 20px 1em;
  box-sizing: border-box;
  font-size: 13px;
  color: var(--vscode-foreground, var(--fg));
}

.ext-welcome-entry {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
}

.ext-welcome-line {
  width: 100%;
  margin: 1em 0 0;
  line-height: 1.4;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}

.ext-welcome-button-container {
  width: 100%;
  max-width: 300px;
  margin: 1em auto 0;
}

.ext-welcome-button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  max-width: 300px;
  height: 28px;
  padding: 4px 12px;
  border: 0;
  border-radius: 2px;
  background: var(--vscode-button-background, var(--accent));
  color: var(--vscode-button-foreground, #ffffff);
  font-size: 13px;
  font-weight: 400;
  cursor: pointer;
}

.ext-welcome-button:hover:not(:disabled) {
  background: var(--vscode-button-hoverBackground, color-mix(in srgb, var(--accent) 88%, #fff));
}
.ext-welcome-command-link,
.ext-welcome-link {
  border: 0;
  background: transparent;
  padding: 0;
  font: inherit;
  color: var(--vscode-textLink-foreground, var(--accent));
  text-decoration: none;
  cursor: pointer;
}
.ext-welcome-command-link:hover,
.ext-welcome-link:hover {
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
