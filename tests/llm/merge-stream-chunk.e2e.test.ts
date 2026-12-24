import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("creates a streaming AssistantMessage draft from initial chunks without provider or model", async () => {
  const harness = await createHarnessModules();
  try {
    const llm = await harness.load<typeof import("../../packages/llm/src/index.ts")>(
      "/packages/llm/src/index.ts",
    );

    const start = llm.mergeStreamChunk(undefined, llm.TextStartChunk.create({ index: 0 }));
    expect(start).toBeInstanceOf(llm.AssistantMessage);
    expect(start?.provider).toBe("");
    expect(start?.model).toBe("");
    expect(start?.content).toEqual([llm.TextBlock.create({ text: "" })]);

    const delta = llm.mergeStreamChunk(
      start,
      llm.TextDeltaChunk.create({ index: 0, delta: "hello" }),
    );
    expect(delta).toBeInstanceOf(llm.AssistantMessage);
    expect(llm.extractText(delta!.content)).toBe("hello");
  } finally {
    await harness.close();
  }
});
