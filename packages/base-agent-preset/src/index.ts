import { AgentLoop } from "@harness/agent-loop";
import { useAgentLoop, useAgentLoopKeepAlive } from "@harness/agent-loop/setups";
import { AgentPreset } from "@harness/agent-preset";
import { AgentsMdService } from "@harness/agents-md";
import { useBrowserTools } from "@harness/browser-tools/setups";
import { BuiltinSkillsService } from "@harness/builtin-skills";
import { useBuiltinSkillsRoot } from "@harness/builtin-skills/setups";
import { ChatControlService } from "@harness/chat-control";
import {
  useChatControlErrorHook,
  useChatControlOutputHook,
  useChatControlRetryErrorHook,
  useChatControlRpcHandlers,
  useChatControlRunWatch,
  useChatControlStateSyncHandlers,
  useChatControlSteerToolHook,
  useChatControlStreamChunkHook,
} from "@harness/chat-control/setups";
import { ChatOutlineService } from "@harness/chat-outline";
import { useChatOutlineRpcHandlers } from "@harness/chat-outline/setups";
import { TrajectoryService } from "@harness/trajectory";
import { useTrajectoryHandlers } from "@harness/trajectory/setups";
import { ChatQueueService } from "@harness/chat-queue";
import {
  useChatQueueIdleHook,
  useChatQueuePendingSync,
  useChatQueueRpcHandlers,
  useChatQueueStateSyncHandlers,
} from "@harness/chat-queue/setups";
import { ChatRewindService } from "@harness/chat-rewind";
import { useChatRewindRpcHandlers } from "@harness/chat-rewind/setups";
import { ChatTranscriptService } from "@harness/chat-transcript";
import {
  useChatTranscriptNoticeFilter,
  useChatTranscriptOutputHook,
  useChatTranscriptRpcHandlers,
  useChatTranscriptStreamChunkHook,
  useChatTranscriptStreamHandlers,
  useChatTranscriptToolCallHook,
} from "@harness/chat-transcript/setups";
import { Context } from "@harness/context";
import { ContextInjectionService } from "@harness/context-injection";
import {
  useContextInjectionSeedHook,
  useContextInjectionUpdateHook,
} from "@harness/context-injection/setups";
import { ContextSizeService } from "@harness/context-size";
import { ContextUsageService } from "@harness/context-usage";
import { useContextUsage, useContextUsageStateSyncHandlers } from "@harness/context-usage/setups";
import { optionalInject, useServices } from "@harness/di";
import { KimiExternalHooksService } from "@harness/kimi-external-hooks";
import { KimiPluginRegistry } from "@harness/kimi-plugins";
import { useKimiPluginAgentContributions } from "@harness/kimi-plugins/setups";
import { useAgentLoopRetryOutputHook } from "@harness/llm-retry/setups";
import { ModelSelectionService } from "@harness/model-selection";
import {
  useModelSelectionRecentUsageHook,
  useModelSelectionSessionSync,
  useModelSelectionSubmitGuard,
} from "@harness/model-selection/setups";
import { ModelInput } from "@harness/model-input";
import { PiCompactionService } from "@harness/pi-compaction";
import { SessionExecutorService } from "@harness/session-executor";
import { SessionForkService } from "@harness/session-fork";
import { useSessionForkRpcHandlers } from "@harness/session-fork/setups";
import { useImageStorageRequestHook } from "@harness/image-storage/setups";
import { useSessionInstructionsSource } from "@harness/session-instructions/setups";
import { useSessionSearchBatchHook } from "@harness/session-search/setups";
import { SessionStatusService } from "@harness/session-status";
import { useSessionStatusHook } from "@harness/session-status/setups";
import { SessionTitleService } from "@harness/session-title";
import { useSessionTitleFirstInputHook } from "@harness/session-title/setups";
import { SidechatService } from "@harness/sidechat";
import {
  useSidechatInstructionHook,
  useSidechatRpcHandlers,
  useSidechatSlashCommand,
} from "@harness/sidechat/setups";
import { SkillsService } from "@harness/skills";
import { SlashCommandRegistry } from "@harness/slash-commands";
import { ToolCallService } from "@harness/tool-call";
import { useToolCallContextUsageHook } from "@harness/tool-call/setups";
import { SessionInteractionService } from "@harness/user-interaction";

export abstract class BaseAgentPreset extends AgentPreset {

  override prepare(): void {
    useServices([
      ModelSelectionService,
      KimiExternalHooksService,
      SessionExecutorService,
      SkillsService,
      SlashCommandRegistry,
      ToolCallService,
      SessionStatusService,
      SessionInteractionService,
    ]);
    useModelSelectionSessionSync();
    if (optionalInject(BuiltinSkillsService)) {
      useBuiltinSkillsRoot();
    }
  }

  override setup(): void {
    useServices([
      Context,
      ContextSizeService,
      ContextUsageService,
      PiCompactionService,
      AgentsMdService,
      ModelInput,
      AgentLoop,
      ChatControlService,
      ContextInjectionService,
      ChatTranscriptService,
      ChatOutlineService,
      TrajectoryService,
      ChatQueueService,
      SessionForkService,
      SidechatService,
      SessionTitleService,
      ChatRewindService,
    ]);
    useAgentLoop();
    useModelSelectionRecentUsageHook();
    useAgentLoopRetryOutputHook();
    useChatControlRetryErrorHook();
    useImageStorageRequestHook();
    useSessionTitleFirstInputHook();
    useChatControlStreamChunkHook();
    useChatControlSteerToolHook();
    useChatControlOutputHook();
    useChatControlErrorHook();
    useChatControlRunWatch();
    useChatTranscriptNoticeFilter();
    useChatTranscriptToolCallHook();
    useChatTranscriptStreamChunkHook();
    useChatTranscriptOutputHook();
    useSessionStatusHook();
    useContextInjectionSeedHook();
    useContextInjectionUpdateHook();
    useChatTranscriptRpcHandlers();
    useChatOutlineRpcHandlers();
    useTrajectoryHandlers();
    useChatTranscriptStreamHandlers();
    useChatQueuePendingSync();
    useChatQueueIdleHook();
    useChatQueueStateSyncHandlers();
    useChatQueueRpcHandlers();
    useModelSelectionSubmitGuard();
    useSessionForkRpcHandlers();
    useSidechatSlashCommand();
    useSidechatInstructionHook();
    useSidechatRpcHandlers();
    useSessionSearchBatchHook();
    useChatControlStateSyncHandlers();
    useChatControlRpcHandlers();
    useContextUsage();
    useToolCallContextUsageHook();
    useContextUsageStateSyncHandlers();
    useSessionInstructionsSource();
    if (optionalInject(KimiPluginRegistry)) {
      useKimiPluginAgentContributions();
    }
    useBrowserTools();
    useChatRewindRpcHandlers();
    useAgentLoopKeepAlive();
  }
}
