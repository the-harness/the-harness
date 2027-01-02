<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from "vue";
import { getMessageImages, useImageSrc, type ToolCallStatus } from "@harness/chat-transcript/ui";
import { extractText, type ToolCallBlock, type ToolResultMessage } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { IconButton, ImageLightbox, type LightboxImageItem } from "@harness/ui-components-base";
import { ToolDisclosure } from "@harness/ui-components-tools";
import { useService } from "@harness/ui-di";
import { MarkdownCodeBlock } from "@harness/ui-markdown";
import { UiNotificationService } from "@harness/ui-notifications";
import { parseRunCodeSourcePartial } from "../pragma.ts";
import { PTC_DEFAULT_TIMEOUT_MS, PTC_RUN_CODE_TOOL_NAME, PtcToolResultMessage } from "../types.ts";

const props = defineProps<{
  readonly call: ToolCallBlock;
  readonly result?: ToolResultMessage;
  readonly status?: ToolCallStatus;
  readonly sessionId?: SessionId;
}>();

const notifications = useService(UiNotificationService);
const unavailableImages = reactive(new Set<string>());
const imageSrc = useImageSrc(unavailableImages);
const lightboxIndex = ref<number>();

const outputEl = ref<HTMLPreElement>();
const followOutput = ref(true);
const frozenOutput = ref<string>();

async function copyText(text?: string): Promise<boolean> {
  if (text === undefined) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    notifications.error("Clipboard is not available in this browser");
    return false;
  }
}

const parsedArgs = computed(() =>
  props.call.name === PTC_RUN_CODE_TOOL_NAME
    ? parseRunCodeSourcePartial(props.call.arguments)
    : undefined,
);

const ptcResult = computed(() =>
  props.call.name === PTC_RUN_CODE_TOOL_NAME && props.result instanceof PtcToolResultMessage
    ? props.result
    : undefined,
);

const toolStatus = computed(() => props.status);

const rawOutput = computed(() =>
  props.result ? extractText(props.result.content) : undefined,
);

const resultImages = computed(() =>
  props.result ? getMessageImages(props.result) : [],
);

const codeText = computed(() => parsedArgs.value?.code.replace(/\n+$/, ""));
const descriptionText = computed(() => parsedArgs.value?.description);

const firstCodeLine = computed(() => {
  const code = codeText.value;
  if (!code) return undefined;
  return code
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith("//"));
});

const timeoutText = computed(() => {
  const timeout = parsedArgs.value?.timeout;
  if (typeof timeout !== "number" || timeout === PTC_DEFAULT_TIMEOUT_MS) return undefined;
  return timeout >= 1000 && timeout % 1000 === 0
    ? `timeout ${timeout / 1000}s`
    : `timeout ${timeout}ms`;
});

const errorHeadline = computed(() => {
  const res = ptcResult.value;
  if (res) {
    if (res.ptcStatus === "timeout") {
      return res.ptcError ? `Execution timed out: ${res.ptcError}` : "Execution timed out";
    }
    if (res.ptcStatus === "aborted") return "Execution aborted";
    if (res.ptcStatus === "error") {
      return res.ptcError ? `Execution failed: ${res.ptcError}` : "Execution failed";
    }
    return undefined;
  }
  return toolStatus.value === "error" ? rawOutput.value : undefined;
});

const outputBody = computed(() => {
  const raw = rawOutput.value;
  const res = ptcResult.value;
  if (!res) {
    return toolStatus.value === "error" ? undefined : raw;
  }
  if (!raw) return undefined;
  if (res.ptcStatus === "ok") {
    const stripped = raw.replace(/^Completed in \d+(?:\.\d+)?s\n\n/, "");
    return stripped === "(no output)" ? undefined : stripped;
  }
  const marker = "\n\nOutput before failure:\n";
  const idx = raw.indexOf(marker);
  return idx === -1 ? undefined : raw.slice(idx + marker.length);
});

const displayedOutput = computed(() =>
  followOutput.value || toolStatus.value !== "running"
    ? outputBody.value
    : (frozenOutput.value ?? outputBody.value),
);

const outputLineCount = computed(() => {
  const text = outputBody.value;
  if (!text) return undefined;
  const count = text.split("\n").length;
  return count > 1 ? `${count} lines` : undefined;
});

const showOutputSection = computed(
  () =>
    rawOutput.value !== undefined &&
    (Boolean(outputBody.value) ||
      toolStatus.value === "running" ||
      (!errorHeadline.value && resultImages.value.length === 0)),
);

const lightboxImages = computed<readonly LightboxImageItem[]>(() =>
  resultImages.value
    .map((img, index) => ({
      url: imageSrc(img) ?? "",
      filename: `inspect image ${index + 1}`,
      unavailable: Boolean(img.fileId && unavailableImages.has(img.fileId)),
    }))
    .filter((item) => Boolean(item.url) || item.unavailable),
);

const isExpandable = computed(
  () =>
    Boolean(codeText.value) ||
    rawOutput.value !== undefined ||
    lightboxImages.value.length > 0,
);

function isAtBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= 8;
}

function onOutputScroll() {
  const el = outputEl.value;
  if (!el) return;
  if (isAtBottom(el)) {
    followOutput.value = true;
    frozenOutput.value = undefined;
  } else if (followOutput.value) {
    followOutput.value = false;
    if (toolStatus.value === "running") {
      frozenOutput.value = outputBody.value;
    }
  }
}

watch(
  () => [outputBody.value, toolStatus.value, outputEl.value] as const,
  async () => {
    if (!followOutput.value) return;
    await nextTick();
    if (outputEl.value && followOutput.value) {
      outputEl.value.scrollTop = outputEl.value.scrollHeight;
    }
  },
  { flush: "post" },
);
</script>

<template>
  <ToolDisclosure
    v-if="call.name === PTC_RUN_CODE_TOOL_NAME"
    icon="i-codicon-code"
    name="Run Code"
    :status="toolStatus"
    :expandable="isExpandable"
  >
    <span v-if="descriptionText" class="tl-dim" :title="descriptionText">{{ descriptionText }}</span>
    <code v-else-if="firstCodeLine" class="tl-mono">{{ firstCodeLine }}</code>

    <template #body>
      <div class="tool-panel ptc-panel">
        <template v-if="codeText">
          <div class="tool-panel-head">
            <span class="ptc-section-label">JavaScript</span>
            <span v-if="timeoutText" class="tl-chip">{{ timeoutText }}</span>
            <span class="spacer" />
            <IconButton
              icon="i-codicon-copy"
              label="Copy code"
              @click.stop="copyText(codeText)"
            />
          </div>
          <MarkdownCodeBlock
            :code="codeText"
            lang="javascript"
            :framed="false"
            :complete="toolStatus !== 'running'"
          />
        </template>

        <div v-if="errorHeadline" class="ptc-error" :class="{ 'ptc-bordered': Boolean(codeText) }">
          <span class="i-codicon-error ptc-error-ic" aria-hidden="true" />
          <span class="ptc-error-text">{{ errorHeadline }}</span>
        </div>

        <template v-if="showOutputSection">
          <div
            class="tool-panel-head"
            :class="{ 'ptc-bordered': Boolean(codeText) || Boolean(errorHeadline) }"
          >
            <span class="ptc-section-label">
              {{ errorHeadline ? "Output before failure" : "Output" }}
            </span>
            <span v-if="outputLineCount" class="tl-chip">{{ outputLineCount }}</span>
            <span class="spacer" />
            <IconButton
              v-if="outputBody"
              icon="i-codicon-copy"
              label="Copy output"
              @click.stop="copyText(outputBody)"
            />
          </div>
          <pre
            ref="outputEl"
            class="tool-output"
            :class="{ 'ptc-empty': !displayedOutput }"
            @scroll.passive="onOutputScroll"
          >{{ displayedOutput || (toolStatus === "running" ? "Running…" : "No output") }}</pre>
        </template>

        <div
          v-if="lightboxImages.length"
          class="ptc-images"
          :class="{ 'ptc-bordered': Boolean(codeText) || Boolean(errorHeadline) || showOutputSection }"
        >
          <button
            v-for="(img, index) in lightboxImages"
            :key="index"
            type="button"
            class="ptc-thumb"
            :title="img.filename"
            @click.stop="lightboxIndex = index"
          >
            <img v-if="img.url && !img.unavailable" :src="img.url" :alt="img.filename" />
            <span v-else class="ptc-thumb-unavailable">
              <span class="i-codicon-file-media" aria-hidden="true" />
            </span>
          </button>
        </div>
      </div>

      <ImageLightbox
        v-if="lightboxIndex !== undefined && lightboxImages.length"
        :images="lightboxImages"
        :index="lightboxIndex"
        @close="lightboxIndex = undefined"
      />
    </template>
  </ToolDisclosure>
  <slot v-else />
</template>

<style scoped>
.ptc-panel {
  display: flex;
  flex-direction: column;
}

.ptc-bordered {
  border-top: 1px solid var(--border);
}

.ptc-section-label {
  font-size: 11px;
  font-weight: 500;
  color: var(--subtle);
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.ptc-error {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 6px 10px;
  background: color-mix(in srgb, var(--red) 10%, var(--surface));
  color: var(--red);
  font-size: 11.5px;
  line-height: 1.45;
  user-select: text;
  -webkit-user-select: text;
}

.ptc-error-ic {
  flex-shrink: 0;
  margin-top: 2px;
  font-size: 13px;
}

.ptc-error-text {
  min-width: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.ptc-empty {
  color: var(--subtle);
  font-style: italic;
}

.ptc-images {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px 10px;
  background: var(--code);
}

.ptc-thumb {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface);
  overflow: hidden;
  cursor: pointer;
  max-width: 160px;
  max-height: 100px;
}

.ptc-thumb:hover {
  border-color: var(--accent);
}

.ptc-thumb img {
  display: block;
  max-width: 160px;
  max-height: 100px;
  object-fit: contain;
}

.ptc-thumb-unavailable {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 64px;
  height: 48px;
  color: var(--subtle);
}
</style>
