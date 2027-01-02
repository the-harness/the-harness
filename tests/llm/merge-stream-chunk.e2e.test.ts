import { expect, it } from "vite-plus/test";
import * as llm from "../../packages/llm/src/index.ts";

it("creates a streaming AssistantMessage draft from initial chunks without provider or model", () => {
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
});
