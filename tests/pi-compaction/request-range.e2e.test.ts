import { expect, it } from "vite-plus/test";
import { createCompactionHarness } from "./helpers.ts";

it("keeps concurrent Pi requests tied to their own cutoff and instructions", async () => {
  const harness = await createCompactionHarness();
  const session = await harness.open();
  try {
    for (const text of ["first", "second", "third"]) {
      session.context.pending.push(harness.user(text));
      session.context.commit();
    }
    let started!: () => void;
    const start = new Promise<void>((resolve) => { started = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const inputs: { throughIndex: number; customInstructions?: string }[] = [];
    session.scope.setup(() => {
      session.compaction.hooks.compact.use(async (input) => {
        inputs.push(input);
        if (inputs.length === 1) { started(); await gate; }
        return [harness.user(input.customInstructions ?? "summary")];
      });
    });
    const first = session.compaction.compact(0, { customInstructions: "first instructions" });
    await start;
    const second = session.compaction.compact(1);
    release();
    expect((await first)?.to).toBe(0);
    expect((await second)?.to).toBe(1);
    expect(inputs.map((input) => input.throughIndex)).toEqual([0, 1]);
    expect(inputs[0]?.customInstructions).toBe("first instructions");
    await session.compaction.compact(1, { customInstructions: "different instructions" });
    expect(inputs[2]?.customInstructions).toBe("different instructions");
    expect((await session.compaction.compact(999))?.to).toBe(2);
    expect((await session.compaction.latestSlice())?.to).toBe(2);
  } finally {
    await session.close();
    await harness.close();
  }
});

it("ignores invalid future Pi slices when constructing model messages", async () => {
  const harness = await createCompactionHarness();
  const session = await harness.open({}, ":memory:", "continued");
  try {
    session.context.pending.push(harness.user("unsummarized"));
    const [committed] = session.context.commit();
    session.compaction.slices.set(committed!.id, {
      from: 0, to: 999, systemMessages: [], messages: [harness.user("invalid summary")],
    });
    expect(await session.compaction.latestSlice()).toBeUndefined();
    session.context.pending.push(harness.user("continue"));
    await session.loop.run();
    expect(session.model.requests[0]!.request.messages).toMatchObject([
      { content: [{ text: "unsummarized" }] }, { content: [{ text: "continue" }] },
    ]);
  } finally {
    await session.close();
    await harness.close();
  }
});

it("snapshots the Pi retention budget and cancels a queued request independently", async () => {
  const harness = await createCompactionHarness();
  const session = await harness.open();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  try {
    for (const text of ["first", "second", "third"]) {
      session.context.pending.push(harness.user(text));
      session.context.commit();
    }
    let started!: () => void;
    const start = new Promise<void>((resolve) => { started = resolve; });
    const cutoffs: number[] = [];
    session.scope.setup(() => {
      session.compaction.hooks.compact.use(async (input) => {
        cutoffs.push(input.throughIndex);
        if (cutoffs.length === 1) { started(); await gate; }
        return [harness.user("summary")];
      });
    });
    const first = session.compaction.compact(0);
    await start;
    const controller = new AbortController();
    const cancelled = session.compaction.compact(2, { signal: controller.signal });
    const rejection = expect(cancelled).rejects.toThrow("cancelled");
    controller.abort(new Error("cancelled"));
    await rejection;
    const retained = session.compaction.compact(undefined, { keepRecentTokens: 0 });
    session.compaction.keepRecentTokens = Number.MAX_SAFE_INTEGER;
    session.context.pending.push(harness.user("appended later"));
    session.context.commit();
    release();
    await first;
    expect((await retained)?.to).toBe(1);
    expect(cutoffs).toEqual([0, 1]);
  } finally {
    release();
    await session.close();
    await harness.close();
  }
});
