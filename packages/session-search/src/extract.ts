import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { ChatTimestampField } from "@harness/chat-transcript/types";
import {
  AssistantMessage,
  DeveloperMessage,
  Message,
  SystemMessage,
  TextBlock,
  ThinkingBlock,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
  type MessageId,
  type ToolCallId,
} from "@harness/llm";
import type { SerializedVariant } from "@harness/variants";
import type { LayerIndexConfig, SearchMessageType } from "./types.ts";

export interface ExtractedDoc {
  readonly msgIndex: number;
  readonly messageId: MessageId;
  readonly type: SearchMessageType;
  readonly timestamp: number;
  readonly text: string;
  readonly toolName?: string;
  readonly filePath?: string;
  readonly isError?: boolean;
}

const FILE_PATH_KEYS = [
  "file_path",
  "filePath",
  "path",
  "Path",
  "TargetFile",
  "AbsolutePath",
  "target_file",
  "targetFile",
  "file",
  "filename",
] as const;

export function extractFilePathFromArgs(rawArgs?: string): string | undefined {
  if (!rawArgs) return undefined;
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object") return undefined;
    for (const key of FILE_PATH_KEYS) {
      const value = parsed[key];
      if (typeof value === "string" && value.trim().length > 0) {
        return value.trim();
      }
    }
  } catch {}
  return undefined;
}

export function extractFullMessageText(message: Message): string {
  if (message instanceof UserMessage || message instanceof ToolResultMessage) {
    const parts: string[] = [];
    for (const block of message.content) {
      if (block instanceof TextBlock && block.text) parts.push(block.text);
    }
    return parts.join("\n");
  }
  if (message instanceof AssistantMessage) {
    const parts: string[] = [];
    for (const block of message.content) {
      if (block instanceof TextBlock && block.text) {
        parts.push(block.text);
      } else if (block instanceof ToolCallBlock) {
        parts.push(block.arguments ? `${block.name} ${block.arguments}` : block.name);
      } else if (block instanceof ThinkingBlock && !block.redacted && block.thinking) {
        parts.push(block.thinking);
      }
    }
    return parts.join("\n");
  }
  return "";
}

export const SEARCH_MESSAGE_TYPES: readonly SearchMessageType[] = [
  "user",
  "assistant",
  "tool_call",
  "tool_result",
  "reasoning",
];

export const ZSTD_COMPRESS_FROM_BYTES = 2_048;

export function encodeStoredText(
  text: string,
  compressFromBytes = ZSTD_COMPRESS_FROM_BYTES,
): string | Uint8Array {
  if (compressFromBytes <= 0 || text.length * 3 < compressFromBytes) return text;
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length < compressFromBytes) return text;
  return new Uint8Array(zstdCompressSync(bytes));
}

export function decodeStoredText(value: string | Uint8Array): string {
  return typeof value === "string" ? value : zstdDecompressSync(value).toString("utf8");
}

export const DEFAULT_LAYER_CONFIGS: Record<
  SearchMessageType,
  { readonly enabled: boolean; readonly maxChars: number }
> = {
  user: { enabled: true, maxChars: 256_000 },
  assistant: { enabled: true, maxChars: 256_000 },
  tool_call: { enabled: true, maxChars: 128_000 },
  tool_result: { enabled: true, maxChars: 32_000 },
  reasoning: { enabled: true, maxChars: 128_000 },
};

export function resolveLayerConfig(
  type: SearchMessageType,
  overrides?: Partial<Record<SearchMessageType, LayerIndexConfig>>,
): { readonly enabled: boolean; readonly maxChars: number } {
  const base = DEFAULT_LAYER_CONFIGS[type];
  const custom = overrides?.[type];
  return {
    enabled: custom?.enabled ?? base.enabled,
    maxChars: custom?.maxChars ?? base.maxChars,
  };
}

function truncateText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  if (maxChars <= 0 || trimmed.length <= maxChars) return trimmed;
  return trimmed.slice(0, maxChars);
}

export function isSearchableMessage(message: Message): boolean {
  if (message instanceof SystemMessage) return false;
  if (message instanceof DeveloperMessage) return false;
  if (message instanceof AssistantMessage) return true;
  if (!(message instanceof UserMessage || message instanceof ToolResultMessage)) return false;
  return message.triggersStep;
}

export function extractDocsFromMessages(
  messages: readonly Message[],
  fallbackTimestamp: number,
  layerConfigs?: Partial<Record<SearchMessageType, LayerIndexConfig>>,
): ExtractedDoc[] {
  const docs: ExtractedDoc[] = [];
  const toolCallMeta = new Map<ToolCallId, { readonly toolName: string; readonly filePath?: string }>();

  for (let msgIndex = 0; msgIndex < messages.length; msgIndex++) {
    const message = messages[msgIndex]!;
    if (!isSearchableMessage(message)) continue;

    const timestamp = message.meta.get(ChatTimestampField) ?? fallbackTimestamp;

    if (message instanceof UserMessage) {
      const cfg = resolveLayerConfig("user", layerConfigs);
      if (!cfg.enabled) continue;
      const parts: string[] = [];
      for (const block of message.content) {
        if (block instanceof TextBlock && block.text) parts.push(block.text);
      }
      const text = truncateText(parts.join("\n"), cfg.maxChars);
      if (text) {
        docs.push({ msgIndex, messageId: message.id, type: "user", timestamp, text });
      }
      continue;
    }

    if (message instanceof AssistantMessage) {
      const assistantParts: string[] = [];
      const toolCallParts: string[] = [];
      const reasoningParts: string[] = [];
      let firstToolName: string | undefined;
      let firstFilePath: string | undefined;

      for (const block of message.content) {
        if (block instanceof TextBlock && block.text) {
          assistantParts.push(block.text);
        } else if (block instanceof ToolCallBlock) {
          const filePath = extractFilePathFromArgs(block.arguments);
          if (block.id) {
            toolCallMeta.set(block.id, { toolName: block.name, filePath });
          }
          if (!firstToolName) firstToolName = block.name;
          if (!firstFilePath && filePath) firstFilePath = filePath;
          const callText = block.arguments ? `${block.name} ${block.arguments}` : block.name;
          if (callText) toolCallParts.push(callText);
        } else if (block instanceof ThinkingBlock && !block.redacted && block.thinking) {
          reasoningParts.push(block.thinking);
        }
      }

      const assistantCfg = resolveLayerConfig("assistant", layerConfigs);
      if (assistantCfg.enabled) {
        const text = truncateText(assistantParts.join("\n"), assistantCfg.maxChars);
        if (text) {
          docs.push({ msgIndex, messageId: message.id, type: "assistant", timestamp, text });
        }
      }

      const toolCallCfg = resolveLayerConfig("tool_call", layerConfigs);
      if (toolCallCfg.enabled) {
        const text = truncateText(toolCallParts.join("\n"), toolCallCfg.maxChars);
        if (text) {
          docs.push({
            msgIndex,
            messageId: message.id,
            type: "tool_call",
            timestamp,
            text,
            toolName: firstToolName,
            filePath: firstFilePath,
          });
        }
      }

      const reasoningCfg = resolveLayerConfig("reasoning", layerConfigs);
      if (reasoningCfg.enabled) {
        const text = truncateText(reasoningParts.join("\n"), reasoningCfg.maxChars);
        if (text) {
          docs.push({ msgIndex, messageId: message.id, type: "reasoning", timestamp, text });
        }
      }
      continue;
    }

    if (message instanceof ToolResultMessage) {
      const callMeta = message.toolCallId ? toolCallMeta.get(message.toolCallId) : undefined;
      const cfg = resolveLayerConfig("tool_result", layerConfigs);
      if (!cfg.enabled) continue;
      const parts: string[] = [];
      for (const block of message.content) {
        if (block instanceof TextBlock && block.text) parts.push(block.text);
      }
      const text = truncateText(parts.join("\n"), cfg.maxChars);
      const isError = message.isError === true || /^Exit code [1-9]\d*/im.test(text);
      if (text) {
        docs.push({
          msgIndex,
          messageId: message.id,
          type: "tool_result",
          timestamp,
          text,
          toolName: message.toolName || callMeta?.toolName,
          filePath: callMeta?.filePath,
          isError,
        });
      }
    }
  }

  return docs;
}

export function deserializeTreeNodeMessages(rawValue: string): Message[] {
  const parsed = JSON.parse(rawValue) as {
    readonly message?: SerializedVariant;
  };
  return parsed.message ? [Message.deserialize(parsed.message)] : [];
}
