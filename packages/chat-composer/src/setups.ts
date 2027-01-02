import { useAccessGuard } from "@harness/access";
import { defineSetup, inject, optionalInject, useSetup } from "@harness/di";
import { ContentBlock } from "@harness/llm";
import { RpcServerService } from "@harness/rpc";
import { SessionStorageHost } from "@harness/session-storage";
import { SessionRuntimeManager } from "@harness/session-runtime";
import { SessionPromptCapability } from "@harness/session-manager/access";
import { ComposerDraftRpcContract } from "./contract.ts";
import { composerDraftSchema } from "./index.ts";

const COMPOSER_DRAFT_KEY = "core:ui-chat:draft";

export const useChatComposerDraftRpcHandlers = defineSetup(() => {
  const draft = optionalInject(SessionStorageHost)?.use(COMPOSER_DRAFT_KEY, composerDraftSchema);
  inject(SessionRuntimeManager).hooks.setup.use(({ id }, next) => {
    useSetup(() => {
      useAccessGuard(
        [ComposerDraftRpcContract.endpoints.get.route, ComposerDraftRpcContract.endpoints.set.route],
        (a) => a.can(SessionPromptCapability.create()),
      );
      inject(RpcServerService).useHandlers(ComposerDraftRpcContract, {
        get: async () => {
          const rawBlocks = (await draft?.get(id)) ?? [];
          return rawBlocks.flatMap((raw) => {
            try {
              return [ContentBlock.deserialize(raw)];
            } catch {
              return [];
            }
          });
        },
        set(input) {
          const { blocks } = ComposerDraftRpcContract.endpoints.set.input.parse(input);
          if (!draft) return;
          if (blocks.length === 0) draft.delete(id);
          else draft.set(id, blocks.map((block) => ContentBlock.serialize(block)));
        },
      });
    });
    next();
  });
});
