import { AgentLoop } from "@harness/agent-loop";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { UserMessage } from "@harness/llm";
import { ModelSelectionService, sessionModelIdField } from "@harness/model-selection";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import { SessionManager } from "@harness/session-manager";
import { SessionTitleRpcContract } from "./contract.ts";
import { SessionTitleService } from "./index.ts";
import { sessionTitleField, sessionTitleSourceField } from "./types.ts";

export const useSessionTitleRpcHandlers = defineSetup(() => {
  const manager = inject(SessionManager);
  const digestStore = optionalInject(SessionDigestStore);
  const { rename } = SessionTitleRpcContract.endpoints;

  inject(RpcServerService).useHandlers(SessionTitleRpcContract, {
    rename: (input) => {
      const { id, title } = rename.input.parse(input);
      const trimmed = title.trim();
      if (!trimmed || !manager.sessions.has(id) || !digestStore) return;
      const digest = digestStore.get(id);
      digest.set(sessionTitleField, trimmed);
      digest.set(sessionTitleSourceField, "custom");
    },
  });
});

export const useSessionTitleFirstInputHook = defineSetup(() => {
  const titles = inject(SessionTitleService);
  const digest = inject(SessionDigestService);
  const selection = optionalInject(ModelSelectionService);
  inject(AgentLoop).hooks.prepareMessages.use(async (history, next) => {
    const before = history.length;
    const result = await next(history);
    if (digest.get(sessionTitleField) === undefined) {
      const first = result
        .slice(before)
        .find(
          (message) =>
            message instanceof UserMessage && message.triggersStep,
        );
      if (first instanceof UserMessage) {
        titles.generateTitle(first.content, {
          modelId: selection?.current ?? digest.get(sessionModelIdField),
        });
      }
    }
    return result;
  });
});
