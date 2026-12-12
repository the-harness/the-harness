import { expect, it } from "vite-plus/test";
import { createCompactionHarness } from "./helpers.ts";

it("excludes prior compaction summary messages from retained real user messages", async () => {
  const harness = await createCompactionHarness();
  const { codex, llm, user } = harness;
  const assistant = (text: string) =>
    llm.AssistantMessage.create({
      provider: "mock",
      model: "mock",
      content: [llm.TextBlock.create({ text })],
    });
  const session = await harness.open({}, ":memory:", "first summary", "second summary");
  try {
    session.context.pending.messages.push(user("initial user task"), assistant("initial work"));
    session.context.batch();
    await session.compaction.compact({ reason: "manual" });

    session.context.pending.messages.push(user("follow-up user task"), assistant("follow-up work"));
    session.context.batch();
    const second = await session.compaction.compact({ reason: "manual" });

    const isSummary = (message: unknown) => message instanceof codex.CodexCompactionSummaryMessage;
    expect(second?.messages.filter(isSummary)).toHaveLength(1);
    const retained = second!.messages
      .filter((message) => !isSummary(message))
      .map((message) => llm.extractText((message as InstanceType<typeof llm.UserMessage>).content));
    expect(retained).toEqual(["initial user task", "follow-up user task"]);
    session.model.verify();
  } finally {
    await session.close();
    await harness.close();
  }
});
