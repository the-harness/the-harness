import { describe, expect, it } from "vite-plus/test";
import * as chatTranscriptMod from "../../packages/chat-transcript/src/index.ts";
import * as contextMod from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as linkedTreeMod from "../../packages/linked-tree/src/index.ts";
import * as llmMod from "../../packages/llm/src/index.ts";
import * as sqliteMod from "../../packages/sqlite/src/index.ts";

describe("steer transcript visibility", () => {
  it("excludes pending user inputs from transcript until committed while keeping assistant and notice messages", async () => {
    const root = di.Scope.createRoot();
      try {
        root.provideAll([
          di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
          linkedTreeMod.LinkedTree,
        ]);
        await root.ready();

        const scope = root.createChild();
        scope.provideAll([contextMod.Context, chatTranscriptMod.ChatTranscriptService]);
        await scope.ready();

        try {
          const context = scope.get(contextMod.Context);
          const transcript = scope.get(chatTranscriptMod.ChatTranscriptService);

          const pendingUser = llmMod.UserMessage.create({
            content: [llmMod.TextBlock.create({ text: "steered input" })],
          });
          const pendingAssistant = llmMod.AssistantMessage.create({
            provider: "mock",
            model: "mock-model",
            content: [llmMod.TextBlock.create({ text: "streaming reply" })],
          });
          const pendingNotice = chatTranscriptMod.NoticeMessage.create({
            severity: "info",
            text: "status notice",
          });

          context.pending.push(pendingAssistant, pendingUser, pendingNotice);

          const beforeCommit = await transcript.loadMessages();
          expect(beforeCommit.entries.map((entry) => entry.message.id)).toEqual([
            pendingAssistant.id,
            pendingNotice.id,
          ]);

          context.commit([pendingUser]);

          const afterCommit = await transcript.loadMessages();
          expect(afterCommit.entries.map((entry) => entry.message.id)).toEqual([
            pendingUser.id,
            pendingAssistant.id,
            pendingNotice.id,
          ]);
        } finally {
          scope.dispose();
        }
      } finally {
        root.dispose();
      }
  });
});
