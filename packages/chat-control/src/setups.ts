import { AgentLoop } from "@harness/agent-loop";
import { AgentPresetRegistry } from "@harness/agent-preset";
import { Context } from "@harness/context";
import { ContextInjectionService } from "@harness/context-injection";
import { defineSetup, inject, optionalInject, trackSetupDependency, useSetup } from "@harness/di";
import { ImageStorageService } from "@harness/image-storage";
import {
  AbortedErrorInfo,
  AssistantMessage,
  BlockChunk,
  type ContentBlock,
  DeveloperMessage,
  extractText,
  ImageBlock,
  StreamRetryChunk,
  StreamStartChunk,
  TextBlock,
  TextDeltaChunk,
  ToolCallStartChunk,
  UserMessage,
} from "@harness/llm";
import { useAgentLoopRetryErrorHook } from "@harness/llm-retry/setups";
import { sessionModelIdField } from "@harness/model-selection";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import { sessionWorkspaceIdField } from "@harness/session-digest/types";
import { SessionManager } from "@harness/session-manager";
import {
  SessionTitleService,
  sessionTitleField,
  sessionTitleSourceField,
} from "@harness/session-title";
import { StateSyncServerService } from "@harness/state-sync";
import { ToolCallService } from "@harness/tool-call";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
import { watch } from "reactivity";
import { ChatControlRpcContract, ChatControlStateSyncContract } from "./contract.ts";
import { ChatControlService, isPendingUserInput, resolveSessionPresetId } from "./index.ts";
import { getSteerSignal, markSteerChunk, resetSteerStep } from "./steer.ts";

export const useChatSteerStreamChunkHook = defineSetup(() => {
  const loop = inject(AgentLoop);
  loop.hooks.streamChunk.use((chunk, next) => {
    if (!(chunk instanceof StreamStartChunk)) markSteerChunk(loop);
    return next(chunk);
  });
});

export const useChatSteerToolExecuteHook = defineSetup(() => {
  const loop = inject(AgentLoop);
  inject(ToolCallService).hooks.execute.use((input, next) =>
    next({ ...input, steerSignal: getSteerSignal(loop) }),
  );
});

export const useChatControlRetryErrorHook = defineSetup(() => {
  const control = inject(ChatControlService);
  useAgentLoopRetryErrorHook({
    onRetry: (event) => control.setRetryNotice(event),
  });
});

async function loadMessageImages(
  images: ImageStorageService,
  message: UserMessage,
): Promise<UserMessage> {
  const content: ContentBlock[] = [];
  for (const block of message.content) {
    const id = block instanceof ImageBlock && !block.data ? block.fileId : undefined;
    const loaded = id ? await images.readBase64(id) : null;
    if (!loaded || !(block instanceof ImageBlock)) {
      content.push(block);
      continue;
    }
    content.push(
      ImageBlock.create({
        mimeType: loaded.mimeType,
        data: loaded.data,
        url: block.url,
        fileId: block.fileId,
        filename: block.filename,
        width: block.width,
        height: block.height,
        detail: block.detail,
      }),
    );
  }
  return UserMessage.create({ id: message.id, meta: message.meta, content });
}

export const useChatControlBatchHook = defineSetup(() => {
  const context = inject(Context);
  const images = inject(ImageStorageService);
  const digest = inject(SessionDigestService);
  const sessionTitle = optionalInject(SessionTitleService);
  inject(AgentLoop).hooks.batchMessages.use(async (history, next) => {
    for (let i = 0; i < context.pending.messages.length; i++) {
      const message = context.pending.messages[i]!;
      if (!isPendingUserInput(message)) continue;
      const loaded = await loadMessageImages(images, message);
      const currentIndex = context.pending.messages.indexOf(message);
      if (loaded !== message && currentIndex !== -1) {
        context.pending.messages[currentIndex] = loaded;
      }
    }
    const messages = await next(history);
    if (digest.get(sessionTitleField) === undefined) {
      let first: UserMessage | undefined;
      for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i]!;
        if (isPendingUserInput(msg)) {
          first = msg;
        } else if (msg instanceof AssistantMessage) {
          break;
        }
      }
      if (first) {
        if (sessionTitle) {
          sessionTitle.generateTitle(first.content, {
            modelId: digest.get(sessionModelIdField),
          });
        } else {
          const title = extractText(first.content).slice(0, 42) || "Review attachments";
          if (title.trim()) {
            digest.set(sessionTitleField, title.trim());
            digest.set(sessionTitleSourceField, "fallback");
          }
        }
      }
    }
    return messages;
  });
});

export const useChatControlStreamChunkHook = defineSetup(() => {
  const control = inject(ChatControlService);
  const loop = inject(AgentLoop);
  loop.hooks.streamChunk.use((chunk, next) => {
    if (chunk instanceof StreamStartChunk) {
      resetSteerStep(loop);
    } else if (chunk instanceof StreamRetryChunk) {
      control.setRetryNotice(chunk);
    } else if (chunk instanceof BlockChunk) {
      control.clearRetryNotice();
      if (
        chunk instanceof ToolCallStartChunk ||
        (chunk instanceof TextDeltaChunk && chunk.delta.trim().length > 0)
      ) {
        control.markProduced();
      }
    }
    return next();
  });
});

export const useChatControlOutputHook = defineSetup(() => {
  const control = inject(ChatControlService);
  inject(AgentLoop).hooks.handleOutput.use(async ({ response }, next) => {
    if (response.error) {
      control.recordFailure(response.error.message);
      return;
    }
    await next();
    const text = extractText(response.message.content);
    if (text.trim()) control.recordReply(text);
  });
});

export const useChatControlErrorHook = defineSetup(() => {
  const control = inject(ChatControlService);
  inject(AgentLoop).hooks.handleError.use(async ({ error }, next) => {
    try {
      await next();
    } catch (unhandled) {
      if (!(error instanceof AbortedErrorInfo)) {
        control.recordFailure(unhandled instanceof Error ? unhandled.message : String(unhandled));
      }
      throw unhandled;
    }
  });
});

export const useChatControlRunWatch = defineSetup(() => {
  const control = inject(ChatControlService);
  const context = inject(Context);
  const loop = inject(AgentLoop);
  watch(
    () => loop.isRunning.value,
    (running, wasRunning) => {
      if (running && !wasRunning) {
        control.beginRun();
      } else if (!running && wasRunning) {
        control.finishRun(context);
      }
    },
    { immediate: true, flush: "sync" },
  );
});

export const useChatControlStateSyncHandlers = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    const control = inject(ChatControlService);
    inject(StateSyncServerService).useHandlers(ChatControlStateSyncContract, {
      runId: () => control.runId,
      notice: () => control.notice,
    });
    next();
  });
});

export const useChatControlRpcHandlers = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    const control = inject(ChatControlService);
    inject(RpcServerService).useHandlers(ChatControlRpcContract, {
      start: (message) => control.start(message),
      abortRun: () => void control.abort(),
      steer: () => control.steer(),
    });
    next();
  });
});

export const useChatSessionPresetPrepareSetup = defineSetup(() => {
  inject(SessionManager).hooks.setup.use(({ id }, next) => {
    const digestStore = optionalInject(SessionDigestStore);
    const workspaces = inject(WorkspaceCatalog);
    useSetup(() => {
      const presets = inject(AgentPresetRegistry);
      trackSetupDependency(() => {
        const presetId = resolveSessionPresetId(digestStore, workspaces, presets, id);
        return presetId !== undefined ? presets.presets.get(presetId) : undefined;
      })?.prepare();
    });
    next();
  });
});

export const useChatSessionAgentSetup = defineSetup(() => {
  inject(SessionManager).hooks.setup.use(({ id }, next) => {
    const control = inject(ChatControlService);
    useSetup(() => {
      const sessionInfo = trackSetupDependency(() => inject(SessionManager).sessions.get(id));
      if (!sessionInfo || sessionInfo.draft) return;
      control.hooks.setupAgent.run(undefined);
    });
    next();
  });
});

export const useChatSessionWorkspaceInstructionsSource = defineSetup(() => {
  inject(SessionManager).hooks.setup.use(({ id }, next) => {
    const control = inject(ChatControlService);
    const digestStore = optionalInject(SessionDigestStore);
    const workspaces = optionalInject(WorkspaceCatalog);
    control.hooks.setupAgent.use((_, nextAgent) => {
      inject(ContextInjectionService).useSource(
        "workspace:instructions",
        () => {
          const workspace = workspaces?.resolve(
            digestStore?.digests.get(id)?.get(sessionWorkspaceIdField),
          );
          const parts: string[] = [];
          const extraFolders = workspace?.folders.slice(1).filter((f) => f.trim().length > 0) ?? [];
          if (extraFolders.length > 0) {
            parts.push(
              `Additional workspace folders:\n${extraFolders.map((f) => `- ${f}`).join("\n")}`,
            );
          }
          if (workspace?.instructions.trim()) {
            parts.push(`Workspace instructions:\n${workspace.instructions.trim()}`);
          }
          const prompt = parts.length > 0 ? parts.join("\n\n") : undefined;
          return prompt
            ? DeveloperMessage.create({ content: [TextBlock.create({ text: prompt })] })
            : undefined;
        },
        {
          formatUpdate: (nextMessage) =>
            DeveloperMessage.create({
              content: [
                TextBlock.create({
                  text: `Updated workspace context (this supersedes all earlier workspace instructions and folders in this conversation):\n\n${extractText(nextMessage.content)}`,
                }),
              ],
            }),
          formatRemoval: () =>
            DeveloperMessage.create({
              content: [
                TextBlock.create({
                  text: "The previously provided workspace instructions and additional folders no longer apply.",
                }),
              ],
            }),
        },
      );
      nextAgent();
    });
    next();
  });
});

export const useChatSessionPresetSetup = defineSetup(() => {
  inject(SessionManager).hooks.setup.use(({ id }, next) => {
    const digestStore = optionalInject(SessionDigestStore);
    const workspaces = inject(WorkspaceCatalog);
    useSetup(() => {
      const sessionInfo = trackSetupDependency(() => inject(SessionManager).sessions.get(id));
      if (!sessionInfo || sessionInfo.draft) return;
      const presets = inject(AgentPresetRegistry);
      trackSetupDependency(() => {
        const presetId = resolveSessionPresetId(digestStore, workspaces, presets, id);
        return presetId !== undefined ? presets.presets.get(presetId) : undefined;
      })?.setup();
    });
    next();
  });
});
