import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { AgentLoop } from "@harness/agent-loop";
import { AgentPreset } from "@harness/agent-preset";
import type { AgentPresetId } from "@harness/agent-preset/types";
import { AgentsMdService, type AgentsMdFile } from "@harness/agents-md";
import { brand } from "@harness/brand";
import { CodexApplyPatchService } from "@harness/codex-apply-patch";
import { type CodexCodeModeToolMode } from "@harness/codex-code-mode";
import { useCodexCodeMode } from "@harness/codex-code-mode/setups";
import {
  CodexCompactionService,
  CodexCompactionSummaryMessage,
} from "@harness/codex-compaction";
import {
  useCodexCompactionConstructMessagesHook,
  useCodexCompactionHandleErrorHook,
} from "@harness/codex-compaction/setups";
import {
  CodexWorkspaceTools,
  createRequestUserInputTool,
  shouldEnableRequestUserInput,
} from "@harness/codex-tools";
import {
  useApplyPatchTool,
  useExecCommandTool,
  useUpdatePlanTool,
  useViewImageTool,
  useWebSearchTool,
  useWriteStdinTool,
} from "@harness/codex-tools/setups";
import { CodexMultiAgentService, isCodexSubagent } from "@harness/codex-multi-agent";
import {
  useCodexListAgentsTool,
  useCodexMultiAgentBatchMessagesHook,
  useCodexMultiAgentIdleHook,
  useCodexSendMessageTool,
  useCodexWaitAgentTool,
  useFollowupTaskTool,
  useInterruptAgentTool,
  useSpawnAgentTool,
} from "@harness/codex-multi-agent/setups";
import { CodexPlanService, type CodexCollaborationMode } from "@harness/codex-plan";
import {
  useCodexPlanAgentHooks,
  useCodexPlanRpc,
  useCodexPlanSlashCommand,
  useCodexPlanStateSync,
} from "@harness/codex-plan/setups";
import { useCompactionNotice } from "@harness/compaction-notice/setups";
import { Context } from "@harness/context";
import { ContextInjectionService } from "@harness/context-injection";
import {
  useContextInjectionSeedHook,
  useContextInjectionUpdateHook,
} from "@harness/context-injection/setups";
import { useContextSize } from "@harness/context-size/setups";
import { CwdService } from "@harness/cwd";
import { createDescriptor, inject, optionalInject, useServices } from "@harness/di";
import { useExecutorTargets } from "@harness/executor-manager";
import { JobService } from "@harness/jobs";
import {
  extractText,
  snapshotSystemPrompt,
  SystemMessage,
  TextBlock,
  UserMessage,
  type Message,
} from "@harness/llm";
import { useMcp } from "@harness/mcp/setups";
import { ModelSelectionService } from "@harness/model-selection";
import { SkillsService, UserSkillSource } from "@harness/skills";
import { ToolCallService } from "@harness/tool-call";
import {
  useToolCallBatchDedupHook,
  useToolCallCompaction,
  useToolCallDeclarationsHook,
  useToolCallExecuteHook,
} from "@harness/tool-call/setups";
import { TransportClient } from "@harness/transport";
import { variant } from "@harness/variants";
import { effectScope, onScopeDispose, watchEffect } from "reactivity";
import { codexIcon } from "./icon.ts";
import {
  buildCodexSystemPromptSections,
  renderAgentsMd,
  renderCodexInstructions,
  renderEnvironmentContext,
  type CodexAgentsMdFile,
  type CodexApprovalPolicy,
  type CodexSandboxMode,
  type CodexSystemPromptSection,
} from "./systemPrompt.ts";

export interface CodexCodingAgentOptions {
  readonly instructions?: string;
  readonly developerInstructions?: string;
  readonly compactPrompt?: string;
  readonly updatePlan?: boolean;
  readonly mode?: CodexCollaborationMode;
  readonly interactive?: boolean;
  readonly defaultModeRequestUserInput?: boolean;
  readonly viewImage?: boolean;
  readonly webSearch?: boolean;
  readonly includePermissionsInstructions?: boolean;
  readonly includeCollaborationMode?: boolean;
  readonly includeEnvironmentContext?: boolean;
  readonly includeEnvironmentContextTime?: boolean;
  readonly approvalPolicy?: CodexApprovalPolicy;
  readonly sandboxMode?: CodexSandboxMode;
  readonly networkAccess?: boolean;
  readonly writableRoots?: readonly string[];
  readonly projectDocMaxBytes?: number;
  readonly registerTools?: boolean;
  readonly automaticPromptUpdates?: boolean;
  readonly autoCompactTokenLimit?: number;
  readonly multiAgent?: boolean;
  readonly codeMode?: boolean | CodexCodeModeToolMode;
}

const DEFAULT_PROJECT_DOC_MAX_BYTES = 32768;

@variant("core:codex-coding-agent:preset")
export class CodexCodingAgentPreset extends AgentPreset {
  declare readonly options?: CodexCodingAgentOptions;

  override setup(): void {
    setupCodexCodingAgent(this.options ?? {});
  }
}

export function createCodexCodingAgentPreset(
  options: CodexCodingAgentOptions = {},
): CodexCodingAgentPreset {
  return CodexCodingAgentPreset.create({
    id: brand<AgentPresetId>("codex"),
    name: "Codex",
    description: "Codex-style coding assistant for editing files and running commands",
    icon: codexIcon,
    options,
  });
}

function resolveMaxActiveTokens(options: CodexCodingAgentOptions): number | undefined {
  const model = inject(ModelSelectionService).model;
  const contextWindowLimit =
    model === undefined ? undefined : Math.floor((model.contextWindow * 9) / 10);
  const configured = options.autoCompactTokenLimit;
  if (configured === undefined) return contextWindowLimit;
  return contextWindowLimit === undefined ? configured : Math.min(configured, contextWindowLimit);
}

function setupCodexCodingAgent(options: CodexCodingAgentOptions): void {
  useContextSize();
  const context = inject(Context);
  const loop = inject(AgentLoop);
  const cwd = inject(CwdService);
  const agentsMd = inject(AgentsMdService);
  const skills = inject(SkillsService);
  const codexHome = join(homedir(), ".codex");

  agentsMd.useSearchDir(codexHome);
  skills.hooks.roots.use((_, next) => [
    { directory: join(codexHome, "skills"), source: UserSkillSource.create() },
    ...next(),
  ]);
  const automaticPromptUpdates = options.automaticPromptUpdates !== false;
  const readSections = (): readonly CodexSystemPromptSection[] =>
    buildCodexSystemPromptSections({ ...options, skills: skills.discover() });
  const readAgentsMdFiles = () =>
    collectAgentsMdFiles(
      agentsMd.discover(),
      codexHome,
      options.projectDocMaxBytes ?? DEFAULT_PROJECT_DOC_MAX_BYTES,
    );

  const isSubagent = options.multiAgent === true && isCodexSubagent();
  useServices([JobService, CodexApplyPatchService, ContextInjectionService]);
  if (!isSubagent) {
    useServices([CodexPlanService]);
    const codexPlan = inject(CodexPlanService);
    if (options.mode === "plan" && codexPlan.mode.value !== "plan") {
      codexPlan.setMode("plan");
    }
    useCodexPlanSlashCommand();
    useCodexPlanStateSync();
    useCodexPlanRpc();
    useCodexPlanAgentHooks({ defaultModeRequestUserInput: options.defaultModeRequestUserInput });
  }
  useCompactionNotice();
  useServices([
    createDescriptor(CodexCompactionService, {
      baseInstructions: () => renderCodexInstructions(options),
      compactPrompt: options.compactPrompt,
    }),
  ]);

  useContextInjectionSeedHook();
  useContextInjectionUpdateHook();
  const injection = inject(ContextInjectionService);
  injection.useSource(
    "codex:fragment:agents_md",
    () => {
      const files = readAgentsMdFiles();
      return files.length > 0
        ? createCodexFragmentMessage(renderAgentsMd(files, cwd.cwd))
        : undefined;
    },
    {
      formatUpdate: () =>
        createCodexFragmentMessage(renderAgentsMd(readAgentsMdFiles(), cwd.cwd, "replacement")),
      formatRemoval: () =>
        createCodexFragmentMessage(renderAgentsMd([], cwd.cwd, "removal")),
    },
  );
  if (options.includeEnvironmentContext !== false) {
    injection.useSource("codex:fragment:environment_context", () =>
      createCodexFragmentMessage(
        renderEnvironmentContext(cwd.cwd, {
          includeTime: options.includeEnvironmentContextTime !== false,
        }),
      ),
    );
  }

  let seenSummary: Message | undefined;

  loop.hooks.prepareMessages.use(async (history, next) => {
    if (context.length === 0 && !context.pending.some((m) => m instanceof SystemMessage)) {
      const sections = readSections().map((section) =>
        createCodexPromptSection(section.id, section.text),
      );
      context.pending.unshift(...sections);
    } else if (automaticPromptUpdates) {
      const previous = new Map<string, string>();
      for (const message of snapshotSystemPrompt(
        [...history, ...context.pending].filter(
          (message): message is SystemMessage => message instanceof SystemMessage,
        ),
      )) {
        if (message.sectionId !== undefined) {
          previous.set(message.sectionId, extractText(message.content));
        }
      }
      for (const section of readSections()) {
        if (previous.get(section.id) !== section.text) {
          context.pending.push(createCodexPromptSection(section.id, section.text));
        }
      }
    }
    const messages = [...(await next(history))];
    // Codex compacts before the incoming turn, so a freshly installed summary belongs right
    // before the current user message rather than after it.
    const summary = messages.findLast(
      (message) => message instanceof CodexCompactionSummaryMessage,
    );
    if (summary !== undefined && summary !== seenSummary && messages.at(-1) === summary) {
      seenSummary = summary;
      const lastRealUser = messages.findLastIndex(
        (message) =>
          message instanceof UserMessage &&
          !(message instanceof CodexCompactionSummaryMessage) &&
          message.triggersStep,
      );
      if (lastRealUser >= 0) {
        messages.splice(messages.length - 1, 1);
        messages.splice(lastRealUser, 0, summary);
      }
    }
    return messages;
  });

  useToolCallDeclarationsHook();
  useToolCallBatchDedupHook();
  useToolCallExecuteHook();
  useToolCallCompaction();
  useCodexCompactionConstructMessagesHook({ maxTokens: resolveMaxActiveTokens(options) });
  useCodexCompactionHandleErrorHook();
  if (options.registerTools !== false) {
    if (options.webSearch !== false) useWebSearchTool();
    if (options.updatePlan === true) useUpdatePlanTool();
    if (shouldEnableRequestUserInput({ ...options, isSubagent }) || (!isSubagent && options.interactive !== false)) {
      const codexPlan = !isSubagent ? optionalInject(CodexPlanService) : undefined;
      if (shouldEnableRequestUserInput({ ...options, isSubagent })) {
        inject(ToolCallService).useTool(createRequestUserInputTool());
      } else if (codexPlan !== undefined) {
        const toolCall = inject(ToolCallService);
        let reqScope: ReturnType<typeof effectScope> | undefined;
        onScopeDispose(() => {
          reqScope?.stop();
          reqScope = undefined;
        });
        watchEffect(() => {
          if (codexPlan.mode.value === "plan" && !reqScope) {
            reqScope = effectScope();
            reqScope.run(() => {
              toolCall.useTool(createRequestUserInputTool());
            });
          } else if (codexPlan.mode.value !== "plan" && reqScope) {
            reqScope.stop();
            reqScope = undefined;
          }
        });
      }
    }
    if (options.multiAgent) {
      useServices([CodexMultiAgentService]);
      useCodexMultiAgentIdleHook();
      useCodexMultiAgentBatchMessagesHook();
      useSpawnAgentTool();
      useCodexSendMessageTool();
      useFollowupTaskTool();
      useCodexWaitAgentTool();
      useInterruptAgentTool();
      useCodexListAgentsTool();
    }
    useMcp();
    useExecutorTargets({ id: "@harness/codex-coding-agent/executor", revision: "v1" }, () => {
      useServices([CodexWorkspaceTools]);
      useExecCommandTool();
      useWriteStdinTool();
      if (options.viewImage !== false) useViewImageTool();
      if (options.codeMode && optionalInject(TransportClient)) useApplyPatchTool();
      if (options.codeMode) {
        useCodexCodeMode({
          mode: options.codeMode === true ? "code-mode" : options.codeMode,
          directOnlyTools: ["request_user_input"],
          isDeferredTool: (tool) => tool.name.startsWith("mcp__"),
        });
      }
    });
  }
}

function createCodexPromptSection(sectionId: string, text: string): SystemMessage {
  return SystemMessage.create({
    sectionId,
    content: [TextBlock.create({ text })],
  });
}

function createCodexFragmentMessage(text: string): UserMessage {
  return UserMessage.create({
    content: [TextBlock.create({ text })],
    triggersStep: false,
  });
}

function collectAgentsMdFiles(
  discovered: readonly AgentsMdFile[],
  codexHome: string,
  projectDocMaxBytes: number,
): readonly CodexAgentsMdFile[] {
  if (projectDocMaxBytes === 0) return [];
  const files: CodexAgentsMdFile[] = [];
  const projectDocs: AgentsMdFile[] = [];
  for (const file of discovered) {
    if (dirname(resolve(file.path)) !== codexHome) {
      projectDocs.push(file);
      continue;
    }
    const content = file.content.trim();
    if (content.length > 0) files.push({ path: file.path, content, global: true });
  }
  let remaining = projectDocMaxBytes;
  for (const file of projectDocs) {
    if (remaining === 0) break;
    const bytes = Buffer.from(file.content, "utf8");
    const content =
      bytes.length > remaining ? bytes.subarray(0, remaining).toString("utf8") : file.content;
    if (content.trim().length === 0) continue;
    files.push({ path: file.path, content });
    remaining -= Buffer.byteLength(content, "utf8");
  }
  return files;
}
