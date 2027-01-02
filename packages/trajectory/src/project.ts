import { InFlightDraftField } from "@harness/agent-loop";
import {
  ChatDurationField,
  ChatTimestampField,
  NestedToolCallsField,
  NoticeMessage,
} from "@harness/chat-transcript/types";
import {
  AssistantMessage,
  CacheReadTokensField,
  CacheWriteTokensField,
  ContentBlock,
  DeveloperMessage,
  ImageBlock,
  IncompleteField,
  InputTokensField,
  Message,
  OutputTokensField,
  ReasoningTokensField,
  SystemMessage,
  TextBlock,
  ThinkingBlock,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
  extractText,
  type LlmUsage,
} from "@harness/llm";
import type { TokenUsageRecord } from "@harness/token-usage";
import type {
  TrajectoryContentBlock,
  TrajectoryRecord,
  TrajectoryRequestDetails,
  TrajectorySnapshot,
  TrajectoryStatus,
  TrajectorySystemSection,
  TrajectoryUsage,
} from "./types.ts";

export interface HarnessTrajectoryEntry {
  readonly index: number;
  readonly message: Message;
}

function firstLine(text: string): string {
  return text.split(/\r?\n/).find((line) => line.trim() !== "")?.trim() ?? "";
}

function parseJsonValue(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function compactArgs(raw: string): string {
  const line = firstLine(raw);
  return line.length > 80 ? `${line.slice(0, 77)}...` : line;
}

function toContentBlocks(blocks: readonly ContentBlock[]): TrajectoryContentBlock[] {
  const result: TrajectoryContentBlock[] = [];
  for (const block of blocks) {
    if (block instanceof TextBlock) {
      result.push({ type: "text", content: block.text });
    } else if (block instanceof ThinkingBlock) {
      result.push({
        type: "thinking",
        content: block.redacted ? "[redacted]" : block.thinking,
      });
    } else if (block instanceof ToolCallBlock) {
      result.push({
        type: "tool-call",
        toolName: block.name,
        callId: block.id,
        input: parseJsonValue(block.arguments),
      });
    } else if (block instanceof ImageBlock) {
      result.push({
        type: "image",
        url: block.url ?? (block.data ? `data:${block.mimeType};base64,${block.data}` : undefined),
        alt: block.filename,
      });
    }
  }
  return result;
}

function toTrajectoryUsage(usage: LlmUsage | undefined): TrajectoryUsage | undefined {
  if (!usage) return undefined;
  const input = usage.get(InputTokensField);
  const cacheRead = usage.get(CacheReadTokensField);
  const cacheWrite = usage.get(CacheWriteTokensField);
  const output = usage.get(OutputTokensField);
  const reasoning = usage.get(ReasoningTokensField);
  if (
    input === undefined &&
    cacheRead === undefined &&
    cacheWrite === undefined &&
    output === undefined &&
    reasoning === undefined
  ) {
    return undefined;
  }
  return {
    ...(input !== undefined ? { input } : {}),
    ...(cacheRead !== undefined ? { cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cacheWrite } : {}),
    ...(output !== undefined ? { output } : {}),
    ...(reasoning !== undefined ? { reasoning } : {}),
  };
}

function addUsage(acc: TrajectoryUsage, next: TrajectoryUsage | undefined): TrajectoryUsage {
  if (!next) return acc;
  return {
    input: (acc.input ?? 0) + (next.input ?? 0),
    cacheRead: (acc.cacheRead ?? 0) + (next.cacheRead ?? 0),
    cacheWrite: (acc.cacheWrite ?? 0) + (next.cacheWrite ?? 0),
    output: (acc.output ?? 0) + (next.output ?? 0),
    reasoning: (acc.reasoning ?? 0) + (next.reasoning ?? 0),
  };
}

export function projectHarnessTrajectory(
  entries: readonly HarnessTrajectoryEntry[],
  usageRecords: readonly TokenUsageRecord[] = [],
): TrajectorySnapshot {
  const records: TrajectoryRecord[] = [];
  const requests: TrajectoryRequestDetails[] = [];
  const pendingCalls = new Map<string, TrajectoryRecord>();
  const usageByMessageId = new Map<string, TokenUsageRecord>();
  for (const record of usageRecords) {
    if (record.messageId && record.status !== "retried") {
      usageByMessageId.set(record.messageId, record);
    }
  }

  let turn = 0;
  let step = 0;
  let cumulativeUsage: TrajectoryUsage = {};
  const baseSystemParts: string[] = [];
  const activeSystemSections = new Map<string, string>();
  let lastSystemContextRequestId: string | undefined;
  let lastSystemContextPrompt: string | undefined;

  function currentSystemPrompt(): string | undefined {
    const prompt = [...baseSystemParts, ...activeSystemSections.values()]
      .filter(Boolean)
      .join("\n\n");
    return prompt || undefined;
  }

  for (let i = 0; i < entries.length; i += 1) {
    const { index, message } = entries[i]!;
    const startedAt = message.meta.get(ChatTimestampField) ?? null;
    const durationMs = message.meta.get(ChatDurationField) ?? null;

    if (message instanceof SystemMessage) {
      const group: HarnessTrajectoryEntry[] = [{ index, message }];
      while (i + 1 < entries.length && entries[i + 1]!.message instanceof SystemMessage) {
        i += 1;
        group.push(entries[i]!);
      }

      const sections: TrajectorySystemSection[] = [];
      const previousParts: string[] = [];
      let hasDiff = false;
      const isMidConvo = turn > 0;

      for (const entry of group) {
        const sys = entry.message as SystemMessage;
        const text = extractText(sys.content);
        if (sys.sectionId !== undefined) {
          const previous = activeSystemSections.get(sys.sectionId);
          if (isMidConvo && previous === text) continue;
          const action: TrajectorySystemSection["action"] =
            text === "" ? "removed" : previous === undefined ? "added" : "updated";
          if (text === "") activeSystemSections.delete(sys.sectionId);
          else activeSystemSections.set(sys.sectionId, text);
          if (previous !== undefined) {
            hasDiff = true;
            previousParts.push(previous);
          }
          sections.push({
            id: sys.sectionId,
            content: text,
            ...(previous !== undefined ? { previousContent: previous } : {}),
            ...(isMidConvo ? { action } : {}),
          });
        } else {
          if (text) baseSystemParts.push(text);
          sections.push({ content: text });
        }
      }

      if (sections.length === 0) continue;

      const combined = sections
        .map((s) => s.content)
        .filter(Boolean)
        .join("\n\n");
      const summary = isMidConvo
        ? sections.length === 1
          ? sections[0]!.action === "removed"
            ? `Removed ${sections[0]!.id ?? "system"}`
            : sections[0]!.action === "added"
              ? `Added ${sections[0]!.id ?? "system"}`
              : `Updated ${sections[0]!.id ?? "system"}`
          : `Updated ${sections.map((s) => s.id ?? "system").join(", ")}`
        : sections.length === 1
          ? sections[0]!.id
            ? `System (${sections[0]!.id})`
            : "System prompt"
          : `System prompt (${sections.length} sections)`;

      records.push({
        id: message.id,
        seq: index,
        kind: "system",
        turn: isMidConvo ? turn : null,
        summary,
        status: "complete",
        startedAt,
        input: combined,
        systemSections: sections,
        ...(hasDiff ? { previousInput: previousParts.join("\n\n") } : {}),
      });
      continue;
    }

    if (message instanceof DeveloperMessage) {
      const text = extractText(message.content);
      records.push({
        id: message.id,
        seq: index,
        kind: "context",
        turn: turn === 0 ? null : turn,
        summary: firstLine(text) || "Developer context",
        status: "complete",
        startedAt,
        input: text,
        sourceBlocks: toContentBlocks(message.content),
      });
      continue;
    }

    if (message instanceof NoticeMessage) {
      records.push({
        id: message.id,
        seq: index,
        kind: "context",
        turn: turn === 0 ? null : turn,
        summary: firstLine(message.text) || "Notice",
        status: message.severity === "error" ? "error" : "complete",
        startedAt,
        input: message.text,
      });
      continue;
    }

    if (message instanceof UserMessage) {
      const text = extractText(message.content);
      if (message.triggersStep) {
        turn += 1;
        records.push({
          id: message.id,
          seq: index,
          kind: "user",
          turn,
          summary: firstLine(text) || "User message",
          status: "complete",
          startedAt,
          input: text,
          sourceBlocks: toContentBlocks(message.content),
        });
      } else {
        records.push({
          id: message.id,
          seq: index,
          kind: "context",
          turn: turn === 0 ? null : turn,
          steering: true,
          summary: firstLine(text) || "Steering context",
          status: "complete",
          startedAt,
          input: text,
          sourceBlocks: toContentBlocks(message.content),
        });
      }
      continue;
    }

    if (message instanceof AssistantMessage) {
      step += 1;
      if (turn === 0) turn = 1;
      const requestId = `request-${step}`;
      const isDraft = message.meta.get(InFlightDraftField) === true;
      const incomplete = message.meta.get(IncompleteField);
      const status: TrajectoryStatus = isDraft
        ? "running"
        : incomplete
          ? "error"
          : "complete";

      const textParts: string[] = [];
      const thinkingParts: string[] = [];
      const toolCalls: ToolCallBlock[] = [];
      for (const block of message.content) {
        if (block instanceof TextBlock) textParts.push(block.text);
        else if (block instanceof ThinkingBlock) {
          thinkingParts.push(block.redacted ? "[redacted]" : block.thinking);
        } else if (block instanceof ToolCallBlock) {
          toolCalls.push(block);
        }
      }
      const output = textParts.join("\n");
      const reasoning = thinkingParts.join("\n");
      const usageRecord = usageByMessageId.get(message.id);
      const usage = toTrajectoryUsage(usageRecord?.usage);
      cumulativeUsage = addUsage(cumulativeUsage, usage);

      const summaryText =
        firstLine(output) ||
        (toolCalls.length > 0
          ? toolCalls.map((c) => c.name).join(", ")
          : firstLine(reasoning) || (isDraft ? "Generating..." : "Assistant response"));

      const assistantRecord: TrajectoryRecord = {
        id: message.id,
        seq: index,
        kind: "assistant",
        turn,
        step,
        requestId,
        requestNumber: step,
        summary: summaryText,
        status,
        startedAt: startedAt ?? usageRecord?.createdAt ?? null,
        durationMs,
        provider: message.provider,
        model: message.model,
        output: output || undefined,
        reasoning: reasoning || undefined,
        sourceBlocks: toContentBlocks(message.content),
        interrupted: incomplete !== undefined,
        ...(incomplete
          ? { error: { name: incomplete.constructor.name, reason: incomplete.message } }
          : {}),
        ...(usage ? { usage } : {}),
      };
      records.push(assistantRecord);

      const systemPrompt = currentSystemPrompt();
      const systemContextFields: Partial<Pick<TrajectoryRequestDetails, "systemPrompt" | "contextRequestId">> =
        systemPrompt === undefined
          ? {}
          : systemPrompt === lastSystemContextPrompt && lastSystemContextRequestId !== undefined
            ? { contextRequestId: lastSystemContextRequestId }
            : (() => {
                lastSystemContextPrompt = systemPrompt;
                lastSystemContextRequestId = requestId;
                return { systemPrompt };
              })();

      requests.push({
        id: requestId,
        number: step,
        turn,
        purpose: "generation",
        status,
        provider: message.provider,
        model: message.model,
        startedAt: assistantRecord.startedAt,
        durationMs,
        totalDurationMs: durationMs,
        timingRecorded: durationMs !== null,
        ...systemContextFields,
        ...(usage ? { usage, cumulativeUsage } : {}),
        ...(incomplete
          ? { error: { name: incomplete.constructor.name, message: incomplete.message } }
          : {}),
        resultId: message.id,
      });

      for (const call of toolCalls) {
        const toolRecord: TrajectoryRecord = {
          id: `tool-${call.id}`,
          kind: "tool",
          turn,
          step,
          requestId,
          requestNumber: step,
          parentId: message.id,
          callId: call.id,
          toolName: call.name,
          summary: `${call.name} ${compactArgs(call.arguments)}`.trim(),
          status: incomplete ? "error" : "running",
          startedAt: assistantRecord.startedAt,
          inputRaw: call.arguments,
          input: parseJsonValue(call.arguments),
        };
        pendingCalls.set(call.id, toolRecord);
        records.push(toolRecord);
      }
      continue;
    }

    if (message instanceof ToolResultMessage) {
      const existing = pendingCalls.get(message.toolCallId);
      const resultText = extractText(message.content);
      const output = resultText || toContentBlocks(message.content);
      const status: TrajectoryStatus = message.pending
        ? "running"
        : message.isError
          ? "error"
          : "complete";
      const outputBlocks = toContentBlocks(message.content);

      let parentId: string;
      if (existing) {
        existing.status = status;
        existing.output = output;
        existing.outputBlocks = outputBlocks;
        if (durationMs !== null) existing.durationMs = durationMs;
        if (startedAt !== null) existing.resultObservedAt = startedAt;
        if (!message.pending) pendingCalls.delete(message.toolCallId);
        parentId = existing.id;
      } else {
        const fallback: TrajectoryRecord = {
          id: message.id,
          seq: index,
          kind: "tool",
          turn: turn === 0 ? null : turn,
          step: step || undefined,
          callId: message.toolCallId,
          toolName: message.toolName,
          summary: message.toolName || "Tool result",
          status,
          startedAt,
          resultObservedAt: startedAt,
          durationMs,
          output,
          outputBlocks,
        };
        records.push(fallback);
        parentId = fallback.id;
      }

      const nested = message.meta.get(NestedToolCallsField);
      if (nested && nested.length > 0) {
        for (const entry of nested) {
          try {
            const call = ContentBlock.deserialize(entry.call as Parameters<typeof ContentBlock.deserialize>[0]);
            if (!(call instanceof ToolCallBlock)) continue;
            const res = entry.result
              ? Message.deserialize(entry.result as Parameters<typeof Message.deserialize>[0])
              : undefined;
            const resMsg = res instanceof ToolResultMessage ? res : undefined;
            records.push({
              id: `subtool-${call.id}`,
              kind: "subtool",
              turn: existing?.turn ?? (turn === 0 ? null : turn),
              step: existing?.step ?? (step || undefined),
              requestId: existing?.requestId,
              requestNumber: existing?.requestNumber,
              parentId,
              callId: call.id,
              toolName: call.name,
              summary: `${call.name} ${compactArgs(call.arguments)}`.trim(),
              status: resMsg ? (resMsg.isError ? "error" : "complete") : "running",
              inputRaw: call.arguments,
              input: parseJsonValue(call.arguments),
              ...(resMsg
                ? {
                    output: extractText(resMsg.content),
                    outputBlocks: toContentBlocks(resMsg.content),
                  }
                : {}),
            });
          } catch {
            // Skip malformed nested entry.
          }
        }
      }
    }
  }

  return { records, requests };
}
