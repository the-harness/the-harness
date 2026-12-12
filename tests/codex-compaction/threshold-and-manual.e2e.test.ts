import { expect, it } from "vite-plus/test";
import { createCompactionHarness } from "./helpers.ts";

it("auto-compacts on threshold and drops intermediate assistant/tool turns while keeping real user messages", async () => {
  const harness = await createCompactionHarness();
  const { codex, llm, user } = harness;
  const session = await harness.open(
    { maxTokens: 10 },
    ":memory:",
    "first reply",
    `second reply ${"with more text ".repeat(20)}`,
    "checkpoint summary",
    "resumed reply",
  );
  const texts = (index: number) =>
    session.model.requests[index]!.request.messages.map((message) =>
      llm.extractText((message as InstanceType<typeof llm.UserMessage>).content ?? []),
    );
  try {
    for (const text of ["first user request", "second user request", "third user request"]) {
      session.context.pending.messages.push(user(text));
      await session.loop.run();
    }

    expect(session.model.requests).toHaveLength(4);
    expect(texts(2).at(-1)).toContain("CONTEXT CHECKPOINT COMPACTION");
    const resumed = texts(3);
    expect(resumed.some((text) => text.includes("checkpoint summary"))).toBe(true);
    expect(resumed).toContain("first user request");
    expect(resumed).toContain("third user request");
    expect(resumed).not.toContain("first reply");
    expect(await session.compaction.latestSlice()).toBeDefined();
    expect(
      (await session.compaction.latestSlice())?.messages.some(
        (message) => message instanceof codex.CodexCompactionSummaryMessage,
      ),
    ).toBe(true);
    session.model.verify();
  } finally {
    await session.close();
    await harness.close();
  }
});

it("supports manual compaction via CodexCompactionService.compact", async () => {
  const harness = await createCompactionHarness();
  const { codex, llm, user } = harness;
  const session = await harness.open({}, ":memory:", "manual summary");
  try {
    session.context.pending.messages.push(
      user("implement feature X"),
      llm.AssistantMessage.create({
        provider: "mock",
        model: "mock",
        content: [llm.TextBlock.create({ text: "working on feature X" })],
      }),
    );
    session.context.batch();
    const slice = await session.compaction.compact({ reason: "manual" });
    expect(slice?.to).toBe(session.context.pending.index - 1);
    expect(slice?.messages.at(-1)).toBeInstanceOf(codex.CodexCompactionSummaryMessage);
    session.model.verify();
  } finally {
    await session.close();
    await harness.close();
  }
});
