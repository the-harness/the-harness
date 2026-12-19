import {
  buildSessionProjection,
  collectEntriesForBranchSummary,
  convertToLlm,
  prepareBranchEntries,
  serializeConversation,
  type AgentSession,
  type BranchSummaryEntry,
  type ExtensionRunner,
  type SessionEntry,
  type SessionManager,
} from "@earendil-works/pi-coding-agent";
import { Context } from "@harness/context";
import { createDescriptor, type Scope } from "@harness/di";
import {
  extractText,
  Message,
  SystemMessage,
  TextBlock,
  UserMessage,
} from "@harness/llm";
import {
  ModelContextWindowField,
  ModelOptions,
  ModelService,
  ModelUsageSource,
  type LlmModelInfo,
} from "@harness/model";
import type { ModelProviderManager } from "@harness/model-provider";
import { ReasoningField } from "@harness/model-selection";
import { CompactionSummaryMessage, type PiCompactionService } from "@harness/pi-compaction";
import { SqliteService } from "@harness/sqlite";
import { variant } from "@harness/variants";
import { fromPiContent, piStopReason, piUsage } from "./extension-content.ts";
import type { RetrySummary } from "./pi-events.ts";
import { projectPiContext } from "./session-import.ts";
import { readSessionHistory, type SessionCatalog } from "./session-catalog.ts";
import { readPiToolHistory, readToolHistory } from "./tool-selection.ts";
import { computeFileLists, formatFileOperations } from "./summary-file-operations.ts";
@variant("core:pi-coding-agent:branch-summary-usage-source")
class BranchSummaryUsageSource extends ModelUsageSource {
  override get label(): string {
    return "Branch Summary";
  }
}

const branchSummaryPreamble =
  "The user explored a different conversation branch before returning here.\n" +
  "Summary of that exploration:\n\n";

export interface SessionTreeState {
  readonly branchId: string;
  readonly leafId: string | null;
  readonly entries: readonly SessionEntry[];
  readonly nativeToPi: readonly (readonly [nativeId: string, entryId: string])[];
  readonly checkpoints: readonly (readonly [leafId: string | null, branchId: string])[];
  readonly importedEntryIds: readonly string[];
}

async function forkAtMessage(context: Context, nativeIds: ReadonlySet<string>) {
  const matches = (message: Message) => nativeIds.has(message.id);
  let pendingIndex = -1;
  let offset = 0;
  for (const message of context.pending) {
    if (matches(message)) pendingIndex = offset;
    offset++;
  }
  if (pendingIndex >= 0) {
    return await context.clone(context.length + pendingIndex + 1);
  }
  for await (const { index, message } of context.readBackward()) {
    if (matches(message)) return await context.clone(index + 1);
  }
  return undefined;
}

interface SessionTreeOptions {
  readonly root: Scope;
  readonly catalog: SessionCatalog;
  readonly sessionId: string;
  readonly getContext: () => Context;
  readonly getCompaction: () => PiCompactionService;
  readonly switchContext: (branchId: string) => Promise<void>;
  readonly llm: ModelProviderManager;
  readonly transcript: SessionManager;
  readonly entryIds: Map<string, string>;
  readonly nativeIds: Map<string, string>;
  readonly saved?: SessionTreeState;
  readonly importedEntries: readonly SessionEntry[];
  readonly getRunner: () => ExtensionRunner;
  readonly getModel: () => LlmModelInfo;
  readonly getReasoning: () => boolean | string | undefined;
  readonly getReserveTokens: () => number;
  readonly retrySummary: RetrySummary;
  readonly isBusy: () => boolean;
  readonly restoreTools: () => Promise<void>;
}

export function createSessionTree(options: SessionTreeOptions) {
  const { root, catalog, sessionId, getContext, transcript, entryIds, nativeIds } = options;
  const checkpoints = new Map(options.saved?.checkpoints);
  const imported = new Set(
    options.saved?.importedEntryIds ?? options.importedEntries.map((entry) => entry.id),
  );
  let saved = options.saved !== undefined;
  let running:
    | { readonly controller: AbortController; readonly done: PromiseWithResolvers<void> }
    | undefined;

  function track(nativeId: string, entryId: string): void {
    entryIds.set(nativeId, entryId);
    nativeIds.set(entryId, nativeId);
  }

  function save(branchId = getContext().id): Promise<void> {
    if (!saved) return Promise.resolve();
    return catalog.saveTree(sessionId, {
      branchId,
      leafId: transcript.getLeafId(),
      entries: transcript.getEntries(),
      nativeToPi: [...entryIds],
      checkpoints: [...checkpoints],
      importedEntryIds: [...imported],
    });
  }

  function persist(): Promise<void> {
    saved = true;
    return running ? Promise.resolve() : save();
  }

  const appendLabel = transcript.appendLabelChange.bind(transcript);
  transcript.appendLabelChange = (entryId, label) => {
    const id = appendLabel(entryId, label);
    void persist().catch((error: unknown) => console.error(error));
    return id;
  };

  function setLeaf(leafId: string | null): void {
    if (leafId === null) transcript.resetLeaf();
    else transcript.branch(leafId);
  }

  async function chooseBranch(
    leafId: string | null,
    trackProjectedEntries: boolean,
  ): Promise<string> {
    const context = getContext();
    const entries = transcript.getEntries();
    const projection = buildSessionProjection(entries, leafId);
    const entry = projection.entries.findLast(
      ({ sourceEntry, messages }) =>
        sourceEntry.type === "custom" ||
        sourceEntry.type === "context_edit" ||
        sourceEntry.type === "usage" ||
        messages.length > 0,
    )?.sourceEntry;
    const first = projection.entries[0]?.sourceEntry;
    const expectedSummary = first?.type === "compaction" ? first.id : undefined;
    const hasCompaction = entries.some(({ type }) => type === "compaction");
    const branch = leafId === null ? [] : transcript.getBranch(leafId);
    const expectedTools = readPiToolHistory(branch)?.active;
    const anchor = branch.findLast(({ id }) => id === entry?.id || id === expectedSummary);

    async function forkVisibleHistory(source: Context, matches: ReadonlySet<string>) {
      const branchId = await forkAtMessage(source, matches);
      if (!branchId || (!hasCompaction && expectedTools === undefined)) return branchId;
      const scope = root.createChild({ id: branchId });
      try {
        scope.provide(Context);
        await scope.ready();
        const fork = scope.get(Context);
        if (expectedTools !== undefined) {
          // Pi's pre-prompt tool patch can fall on the other side of a native history cut.
          const actual = readToolHistory(await readSessionHistory(fork), [])?.active ?? [];
          if (
            expectedTools.length !== actual.length ||
            expectedTools.some((name, i) => name !== actual[i])
          ) {
            return undefined;
          }
        }
        // A retained entry can carry a summary written after the selected Pi entry.
        if (!hasCompaction) return branchId;
        for await (const { message } of fork.readBackward()) {
          const slice = await options.getCompaction().slices.get(message.id);
          if (slice === undefined) continue;
          const summary = slice.messages.find(
            (m) => m instanceof CompactionSummaryMessage,
          );
          return summary &&
            expectedSummary === entryIds.get(summary.id) &&
            expectedSummary !== undefined
            ? branchId
            : undefined;
        }
        return expectedSummary === undefined ? branchId : undefined;
      } finally {
        scope.dispose();
      }
    }

    if (entry && leafId && !imported.has(leafId)) {
      const matches = new Set(
        [...entryIds]
          .filter(([, entryId]) => entryId === entry.id || entryId === anchor?.id)
          .map(([nativeId]) => nativeId),
      );
      if (matches.size > 0) {
        const current = await forkVisibleHistory(context, matches);
        if (current) return current;
        for (const [checkpointLeaf, branchId] of checkpoints) {
          if (
            branchId === context.id ||
            !checkpointLeaf ||
            !transcript.getBranch(checkpointLeaf).some(({ id }) => id === entry.id)
          )
            continue;
          const scope = root.createChild({ id: branchId });
          try {
            scope.provide(Context);
            await scope.ready();
            const forked = await forkVisibleHistory(scope.get(Context), matches);
            if (forked) return forked;
          } finally {
            scope.dispose();
          }
        }
      }
    }
    const { messages, nativeToPi } = projectPiContext(projection);
    const branchId = crypto.randomUUID();
    const scope = root.createChild({ id: branchId });
    try {
      scope.provide(Context);
      await scope.ready();
      const branchContext = scope.get(Context);
      if (messages.length > 0) {
        branchContext.commit(messages);
      }
      if (trackProjectedEntries) {
        for (const [nativeId, entryId] of nativeToPi) track(nativeId, entryId);
      }
    } finally {
      scope.dispose();
    }
    return branchId;
  }

  async function summarize(
    entries: SessionEntry[],
    signal: AbortSignal,
    instructions?: string,
    replace?: boolean,
  ) {
    const model = options.getModel();
    const prepared = prepareBranchEntries(
      entries,
      Math.max(0, (model.get(ModelContextWindowField) ?? 0) - options.getReserveTokens()),
    );
    if (prepared.messages.length === 0) return undefined;
    const prompt =
      "Summarize the branch being left. Preserve decisions, changes, relevant files, and open work for the agent continuing on another branch.";
    const request =
      replace && instructions ? instructions : [prompt, instructions].filter(Boolean).join("\n\n");
    const reasoning = options.getReasoning();
    const payload = {
      provider: model.provider,
      model: model.id,
      options: reasoning === undefined ? undefined : new ModelOptions().set(ReasoningField, reasoning),
      usageSource: BranchSummaryUsageSource.create(),
      signal,
      messages: [
        SystemMessage.create({ content: [TextBlock.create({ text: request })] }),
        UserMessage.create({
          content: [
            TextBlock.create({ text: serializeConversation(convertToLlm(prepared.messages)) }),
          ],
        }),
      ],
    };
    const result = await options.retrySummary(
      { type: "summarization_retry_attempt_start", source: "branchSummary" },
      signal,
      async () => {
        const scope = options.llm.getModelScope(payload.model);
        if (!scope) throw new Error(`unknown model '${payload.model}'`);
        const stream = scope.get(ModelService).stream(payload);
        for await (const _chunk of stream) {
        }
        const result = await stream.result();
        signal.throwIfAborted();
        const stopReason = piStopReason(result);
        if (stopReason !== "stop") {
          throw new Error(result.error?.message ?? `Branch summary stopped with ${stopReason}`);
        }
        return result;
      },
    );
    const details = computeFileLists(prepared.fileOps);
    const summary = result.message.content
      .filter((block) => block instanceof TextBlock)
      .map((block) => block.text)
      .join("\n");
    return {
      summary:
        branchSummaryPreamble +
        summary +
        formatFileOperations(details.readFiles, details.modifiedFiles),
      usage: result.usage ? piUsage(result.usage) : undefined,
      details,
    };
  }

  const navigate: AgentSession["navigateTree"] = async (targetId, request = {}) => {
    if (running || options.isBusy())
      throw new Error(
        "Wait for the current operation to finish before navigating the session tree.",
      );
    const oldLeafId = transcript.getLeafId();
    if (targetId === oldLeafId) return { cancelled: false };
    const target = transcript.getEntry(targetId);
    if (!target) throw new Error(`Entry ${targetId} not found`);
    const { entries, commonAncestorId } = collectEntriesForBranchSummary(
      transcript,
      oldLeafId,
      targetId,
    );
    const edited =
      target.type === "message" && target.message.role === "user"
        ? target.message.content
        : target.type === "custom_message"
          ? target.content
          : undefined;
    const leafId = edited === undefined ? target.id : target.parentId;
    const editorText = edited === undefined ? undefined : extractText(fromPiContent(edited));
    const operation = { controller: new AbortController(), done: Promise.withResolvers<void>() };
    const { signal } = operation.controller;
    const previousBranchId = getContext().id;
    let changedLeaf = false;
    running = operation;
    try {
      const negotiated = await options.getRunner().emit({
        type: "session_before_tree",
        preparation: {
          targetId,
          oldLeafId,
          commonAncestorId,
          entriesToSummarize: entries,
          userWantsSummary: request.summarize ?? false,
          customInstructions: request.customInstructions,
          replaceInstructions: request.replaceInstructions,
          label: request.label,
        },
        signal,
      });
      if (negotiated?.cancel) return { cancelled: true };
      signal.throwIfAborted();
      const supplied = request.summarize ? negotiated?.summary : undefined;
      const summary =
        supplied ??
        (request.summarize && entries.length > 0
          ? await summarize(
              entries,
              signal,
              negotiated?.customInstructions ?? request.customInstructions,
              negotiated?.replaceInstructions ?? request.replaceInstructions,
            )
          : undefined);
      const branchId = await chooseBranch(leafId, true);
      signal.throwIfAborted();
      checkpoints.set(oldLeafId, previousBranchId);
      const label = negotiated?.label ?? request.label;
      let summaryEntry: BranchSummaryEntry | undefined;
      changedLeaf = true;
      if (summary?.summary) {
        const id = transcript.branchWithSummary(
          leafId,
          summary.summary,
          summary.details,
          !!supplied,
          summary.usage,
        );
        const entry = transcript.getEntry(id);
        if (entry?.type !== "branch_summary") throw new Error("Branch summary was not projected");
        summaryEntry = entry;
        const { messages } = projectPiContext(
          buildSessionProjection([{ ...entry, parentId: null }]),
        );
        const scope = root.createChild({ id: branchId });
        try {
          scope.provide(Context);
          await scope.ready();
          const pending = scope.get(Context).pending;
          for (const message of messages) {
            const raw = Message.serialize(message) as Record<string, unknown>;
            raw.triggersStep = false;
            const hidden = Message.deserialize(raw as never);
            pending.push(hidden);
            track(hidden.id, id);
          }
        } finally {
          scope.dispose();
        }
        if (label) transcript.appendLabelChange(id, label);
      } else {
        setLeaf(leafId);
        if (label) transcript.appendLabelChange(targetId, label);
      }
      await root.get(SqliteService).flush();
      saved = true;
      await save(branchId);
      await options.switchContext(branchId);
      await options.restoreTools();
      running = undefined;
      await options.getRunner().emit({
        type: "session_tree",
        newLeafId: transcript.getLeafId(),
        oldLeafId,
        summaryEntry,
        fromExtension: summaryEntry ? !!supplied : undefined,
      });
      return { cancelled: false, editorText, summaryEntry };
    } catch (error) {
      if (changedLeaf && getContext().id === previousBranchId) setLeaf(oldLeafId);
      if (signal.aborted) return { cancelled: true, aborted: true };
      throw error;
    } finally {
      if (running === operation) running = undefined;
      operation.done.resolve();
    }
  };
  return {
    get isNavigating() {
      return running !== undefined;
    },
    navigate,
    forkAt: (leafId: string | null) => chooseBranch(leafId, true),
    persist,
    save,
    abort() {
      running?.controller.abort();
    },
    waitForIdle: () => running?.done.promise ?? Promise.resolve(),
  };
}
