import { AgentPresetRegistry, type AgentPreset } from "@harness/agent-preset";
import { ChatSession } from "@harness/chat-session";
import { inject } from "@harness/di";
import { createKeyedQueue } from "@harness/gateway";
import { LlmService } from "@harness/llm";
import { RpcServerService } from "@harness/rpc";
import { SessionManager } from "@harness/session-manager";
import { SlashCommandRegistry, SlashCommandsStateSyncContract } from "@harness/slash-commands";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { StreamServerService } from "@harness/stream";
import { computed } from "reactivity";
import { ChatRpcContract, ChatStateSyncContract, ChatStreamContract } from "../contract.ts";
import { BuiltinSlashCommand, type ChatPreset, type ChatSlashCommand } from "../types.ts";

const BUILTIN_SLASH_COMMANDS: readonly ChatSlashCommand[] = [
  Object.assign(new BuiltinSlashCommand(), {
    name: "new",
    description: "Start a new conversation",
  }),
  Object.assign(new BuiltinSlashCommand(), {
    name: "clear",
    description: "Clear the composer input",
  }),
  Object.assign(new BuiltinSlashCommand(), {
    name: "abort",
    description: "Abort the current run",
  }),
];

// Session calls reach the session scope through the transport routing set up by useSessionsHandlers.
export function useChatHandlers(): void {
  const llm = inject(LlmService);
  const presets = inject(AgentPresetRegistry);
  const listings = {
    listModels: () => llm.models.map(({ id, name, provider, reasoning, defaultReasoning }) => ({ id, name, provider, reasoning, defaultReasoning })),
    listPresets: () => [...presets.presets.values()].map(toChatPreset),
  };
  inject(RpcServerService).useHandlers(ChatRpcContract, listings);

  inject(SessionManager).useSessionSetup(() => {
    const session = inject(ChatSession);
    const acknowledgements = createKeyedQueue();
    inject(StateSyncServerService).useHandlers(ChatStateSyncContract, {
      pending: () => session.pending,
      queue: () => session.queue,
      status: () => session.status,
    });
    const slashCommands = inject(SlashCommandRegistry);
    const commands = new SyncedValueHost<ChatSlashCommand[]>(
      computed(() => [...BUILTIN_SLASH_COMMANDS, ...slashCommands.commands.value]),
    );
    inject(StateSyncServerService).useHandlers(SlashCommandsStateSyncContract, {
      commands: () => commands,
    });
    inject(RpcServerService).useHandlers(ChatRpcContract, {
      ...listings,
      loadMessages: (input) => session.loadMessages(input),
      configure: (input) => session.configure(input),
      start: (input) => session.start(input),
      abortRun: () => void session.abort(),
      acknowledgeStatus: (_input, ctx) =>
        acknowledgements.run("", async () => {
          ctx.signal?.throwIfAborted();
          return session.acknowledgeStatus();
        }),
    });
    inject(StreamServerService).useHandlers(ChatStreamContract, {
      attachStream: (_input, ctx) => session.attach(ctx.signal),
    });
  });
}

function toChatPreset({ id, name, description, icon }: AgentPreset): ChatPreset {
  return { id, name, description, icon };
}
