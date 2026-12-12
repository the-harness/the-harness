import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type ContextModule = typeof import("../../packages/context/src/index.ts");
type DiModule = typeof import("../../packages/di/src/index.ts");
type LinkedTreeModule = typeof import("../../packages/linked-tree/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type ReactivityModule = typeof import("reactivity");
type SqliteModule = typeof import("../../packages/sqlite/src/index.ts");

let harness: HarnessModules;
let contextModule: ContextModule;
let di: DiModule;
let linkedTree: LinkedTreeModule;
let llm: LlmModule;
let reactivity: ReactivityModule;
let sqlite: SqliteModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  [contextModule, di, linkedTree, llm, reactivity, sqlite] = await Promise.all([
    harness.load<ContextModule>("/packages/context/src/index.ts"),
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<LinkedTreeModule>("/packages/linked-tree/src/index.ts"),
    harness.load<LlmModule>("/packages/llm/src/index.ts"),
    harness.load<ReactivityModule>("/packages/llm/node_modules/reactivity/dist/index.js"),
    harness.load<SqliteModule>("/packages/sqlite/src/index.ts"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

function message(id: string) {
  return llm.UserMessage.create({ content: [llm.TextBlock.create({ text: id })] });
}

function textOf(message: InstanceType<LlmModule["Message"]>): string {
  return llm.extractText((message as InstanceType<LlmModule["ContentMessage"]>).content);
}

async function createContext(
  initialPending?: readonly InstanceType<LlmModule["Message"]>[],
  path = ":memory:",
  id = `context-${crypto.randomUUID()}`,
) {
  const scope = di.Scope.createRoot({ id });
  scope.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path }),
    linkedTree.LinkedTree,
    contextModule.Context,
  ]);
  const context = scope.get(contextModule.Context);
  await scope.ready();
  if (initialPending?.length) {
    context.pending.messages.push(...initialPending);
  }
  return { scope, context };
}

describe("context batches", () => {
  it("does not persist a fork after its source context is disposed", async () => {
    const root = di.Scope.createRoot();
    root.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
      linkedTree.LinkedTree,
    ]);
    const database = root.get(sqlite.SqliteService);
    try {
      const owner = root.createChild({ id: "source-context" });
      owner.provide(contextModule.Context);
      const source = owner.get(contextModule.Context);
      await owner.ready();
      source.pending.messages.push(message("first"), message("second"));
      source.batch();
      const at = { batchIndex: 0, messageCount: 1 };
      const liveId = await source.clone(at);
      owner.dispose();
      await expect(source.clone(at)).rejects.toThrow(
        'Context "source-context" is disposed',
      );
      await expect(source.clone({ batchIndex: 0 })).rejects.toThrow(
        'Context "source-context" is disposed',
      );
      await expect(source.clone()).rejects.toThrow(
        'Context "source-context" is disposed',
      );
      await database.flush();
      expect(await database.read("SELECT id FROM tree_branches ORDER BY id")).toEqual(
        [liveId, "source-context"].sort().map((id) => ({ id })),
      );
      const copyScope = root.createChild({ id: liveId });
      copyScope.provide(contextModule.Context);
      const copy = copyScope.get(contextModule.Context);
      await copyScope.ready();
      const batches = await Array.fromAsync(copy.readBackward());
      expect(batches.flatMap(({ messages }) => messages.map(textOf))).toEqual(["first"]);
    } finally {
      root.dispose();
      await database.close();
    }
  });

  it("isolates historical batch edits across forks and database reopen", async () => {
    const artifacts = join(process.cwd(), "temp", "artifacts");
    mkdirSync(artifacts, { recursive: true });
    const directory = mkdtempSync(join(artifacts, "context-fork-isolation-"));
    const path = join(directory, "context.db");
    const field = contextModule.BatchMeta.defineField(
      "test:context:fork-label",
      z.string(),
    );
    const history = (context: InstanceType<ContextModule["Context"]>) =>
      Array.fromAsync(context.readBackward(), (batch) => ({
        messages: batch.messages.map(textOf),
        label: batch.meta.get(field),
      }));
    let copyId: string;
    let cutId: string;
    try {
      const { context, scope } = await createContext([message("one")], path, "source");
      try {
        const first = context.batch();
        first.meta.set(field, "before fork");
        context.pending.messages.push(message("two"), message("three"));
        const second = context.batch();
        context.pending.messages.push(message("queued"));

        copyId = await context.clone();
        const copyScope = scope.createChild({ id: copyId });
        copyScope.provide(contextModule.Context);
        const copy = copyScope.get(contextModule.Context);
        await copyScope.ready();
        first.meta.set(field, "source");
        second.meta.set(field, "source tail");
        const [copyTail, copyFirst] = await Array.fromAsync(copy.readBackward());
        expect(copyFirst!.meta.get(field)).toBe("before fork");
        expect(copyTail!.meta.get(field)).toBeUndefined();
        copyFirst!.meta.set(field, "copy");
        copyTail!.meta.set(field, "copy tail");
        copy.pending.messages.splice(0, 1, message("copy pending"));

        cutId = await copy.clone({ batchIndex: 1, messageCount: 1 });
        await copy.unbatch();
        const replacement = copy.batch();
        copyTail!.meta.set(field, "detached");
        expect(replacement.meta.get(field)).toBeUndefined();
        copyFirst!.meta.set(field, "later");
        expect(await history(context)).toEqual([
          { messages: ["two", "three"], label: "source tail" },
          { messages: ["one"], label: "source" },
        ]);
      } finally {
        await scope.get(sqlite.SqliteService).close();
        scope.dispose();
      }

      const reader = await createContext(undefined, path, "source");
      try {
        const copyScope = reader.scope.createChild({ id: copyId });
        copyScope.provide(contextModule.Context);
        const copy = copyScope.get(contextModule.Context);
        const cutScope = reader.scope.createChild({ id: cutId });
        cutScope.provide(contextModule.Context);
        const cut = cutScope.get(contextModule.Context);
        expect(await history(reader.context)).toEqual([
          { messages: ["two", "three"], label: "source tail" },
          { messages: ["one"], label: "source" },
        ]);
        expect(reader.context.pending.messages.map(textOf)).toEqual(["queued"]);
        expect(await history(copy)).toEqual([
          { messages: ["two", "three", "copy pending"], label: undefined },
          { messages: ["one"], label: "later" },
        ]);
        expect(await history(cut)).toEqual([
          { messages: ["two"], label: undefined },
          { messages: ["one"], label: "copy" },
        ]);
      } finally {
        await reader.scope.get(sqlite.SqliteService).close();
        reader.scope.dispose();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("restores nested message variants from batch metadata after reopening the database", async () => {
    const artifacts = join(process.cwd(), "temp", "artifacts");
    mkdirSync(artifacts, { recursive: true });
    const directory = mkdtempSync(join(artifacts, "context-batch-meta-"));
    const path = join(directory, "context.db");
    const field = contextModule.BatchMeta.defineField(
      "test:context:messages",
      z.object({ messages: z.array(llm.Message.schema()) }),
    );
    try {
      const writer = await createContext([message("first message")], path, "persisted");
      try {
        writer.context.batch().meta.set(field, { messages: [message("nested message")] });
      } finally {
        await writer.scope.get(sqlite.SqliteService).close();
        writer.scope.dispose();
      }
      const reader = await createContext(undefined, path, "persisted");
      try {
        const batches = [];
        for await (const batch of reader.context.readBackward()) batches.push(batch);
        const nested = batches[0]?.meta.get(field)?.messages[0];
        expect(nested).toBeInstanceOf(llm.UserMessage);
        expect(textOf(nested!)).toBe("nested message");
      } finally {
        await reader.scope.get(sqlite.SqliteService).close();
        reader.scope.dispose();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each(["preparation", "commit", "multiple SQL statements"] as const)(
    "restores pending messages after a later write fails during %s",
    async (failure) => {
      const artifacts = join(process.cwd(), "temp", "artifacts");
      mkdirSync(artifacts, { recursive: true });
      const directory = mkdtempSync(join(artifacts, "context-batch-rollback-"));
      const path = join(directory, "context.db");
      const writer = await createContext([message("keep")], path, "session");
      const database = writer.scope.get(sqlite.SqliteService);
      try {
        await database.flush();
        writer.context.batch();
        const flushed = database.flush();
        if (failure === "preparation") {
          expect(() => database.write("SELECT 1")).toThrow("Expected a SQLite data mutation");
        } else if (failure === "multiple SQL statements") {
          database.write("UPDATE tree_branches SET state = '[]'; /* next */ DELETE FROM tree_branches");
        } else {
          database.write("INSERT INTO tree_branches (id, state) VALUES (?, ?)",
              "session",
              "[]",);
        }
        await expect(flushed).rejects.toThrow();
        expect(() => database.write("DELETE FROM tree_branches")).toThrow();
        await expect(database.close()).rejects.toThrow();

        const reader = await createContext(undefined, path, "session");
        try {
          expect(reader.context.pending.index).toBe(0);
          expect(reader.context.pending.messages.map(textOf)).toEqual(["keep"]);
        } finally {
          await reader.scope.get(sqlite.SqliteService).close();
          reader.scope.dispose();
        }
      } finally {
        writer.scope.dispose();
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );

  it.each([
    { transition: "batch", pendingCount: 0, batchCount: 1 },
    { transition: "unbatch", pendingCount: 1, batchCount: 0 },
  ] as const)(
    "persists pending edits from a synchronous observer during $transition",
    async ({ transition, pendingCount, batchCount }) => {
      const artifacts = join(process.cwd(), "temp", "artifacts");
      mkdirSync(artifacts, { recursive: true });
      const directory = mkdtempSync(join(artifacts, "context-pending-observer-"));
      const path = join(directory, "context.db");
      try {
        const writer = await createContext([message("original")], path, "persisted");
        try {
          if (transition === "unbatch") writer.context.batch();
          const observed = message("observed");
          const pending = writer.context.pending.messages;
          const stop = reactivity.watchSyncEffect(() => {
            if (pending.length === pendingCount) pending.splice(0, pendingCount, observed);
          });
          try {
            writer.context[transition]();
            expect(pending.map(textOf)).toEqual(["observed"]);
          } finally {
            stop();
          }
        } finally {
          await writer.scope.get(sqlite.SqliteService).close();
          writer.scope.dispose();
        }

        const reader = await createContext(undefined, path, "persisted");
        try {
          expect(reader.context.pending.index).toBe(batchCount);
          expect(reader.context.pending.messages.map(textOf)).toEqual(["observed"]);
        } finally {
          await reader.scope.get(sqlite.SqliteService).close();
          reader.scope.dispose();
        }
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );

  it("drops the claimed pending when the batch hook throws", async () => {
    const { scope, context } = await createContext([message("keep")]);
    try {
      scope.run(() =>
        context.hooks.batch.use(() => {
          throw new Error("batch hook failed");
        }),
      );

      expect(() => context.batch()).toThrow("batch hook failed");
      expect(context.pending.index).toBe(0);
      expect(context.pending).toEqual([]);
    } finally {
      scope.dispose();
    }
  });

  it("cannot commit a retained batch continuation after its call returns", async () => {
    const artifacts = join(process.cwd(), "temp", "artifacts");
    mkdirSync(artifacts, { recursive: true });
    const directory = mkdtempSync(join(artifacts, "context-batch-continuation-"));
    const path = join(directory, "context.db");
    const id = "continued-batch";
    const root = di.Scope.createRoot();
    root.provideAll([di.createDescriptor(sqlite.SqliteService, { path }), linkedTree.LinkedTree]);
    const database = root.get(sqlite.SqliteService);
    try {
      try {
        const owner = root.createChild({ id });
        owner.provide(contextModule.Context);
        const context = owner.get(contextModule.Context);
        await owner.ready();
        let commitLate: (() => unknown) | undefined;
        owner.run(() =>
          context.hooks.batch.use((messages, next) => {
            commitLate = () => next([message("late")]);
            return next(messages);
          }),
        );
        context.pending.messages.push(message("accepted"));
        expect(context.batch().messages.map(textOf)).toEqual(["accepted"]);
        expect(commitLate).toThrow("Context batch can only commit during its hook call");
        owner.dispose();
        expect(commitLate).toThrow("Context batch can only commit during its hook call");
      } finally {
        root.dispose();
        await database.close();
      }
      const reopened = await createContext(undefined, path, id);
      try {
        const batches = await Array.fromAsync(reopened.context.readBackward());
        expect(batches.flatMap(({ messages }) => messages.map(textOf))).toEqual(["accepted"]);
      } finally {
        const database = reopened.scope.get(sqlite.SqliteService);
        reopened.scope.dispose();
        await database.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("batches pending messages through the hook and reads them back newest first", async () => {
    const { scope, context } = await createContext([message("m1"), message("m2")]);
    try {
      context.pending.messages.push(message("m3"));

      const first = context.batch();
      expect(first.index).toBe(0);
      expect(first.messages.map(textOf)).toEqual(["m1", "m2", "m3"]);
      expect(context.pending).toEqual([]);
      expect(context.pending.index).toBe(1);

      context.pending.messages.push(message("m4"));
      const second = context.batch();
      expect(second.index).toBe(1);
      expect(second.messages.map(textOf)).toEqual(["m4"]);

      const seen: number[] = [];
      for await (const batch of context.readBackward()) {
        seen.push(batch.index);
      }
      expect(seen).toEqual([1, 0]);
    } finally {
      scope.dispose();
    }
  });

  it("unbatches the last batch back to the front of pending and refuses to unbatch none", async () => {
    const { scope, context } = await createContext([message("m1")]);
    try {
      context.batch();
      context.pending.messages.push(message("m2"));
      context.batch();
      context.pending.messages.push(message("m3"));

      await context.unbatch();
      expect(context.pending.index).toBe(1);
      expect(context.pending.messages.map(textOf)).toEqual(["m2", "m3"]);

      await context.unbatch();
      expect(context.pending.index).toBe(0);
      expect(context.pending.messages.map(textOf)).toEqual(["m1", "m2", "m3"]);

      await expect(context.unbatch()).rejects.toThrow("no committed batch to unbatch");
    } finally {
      scope.dispose();
    }
  });

  it("snapshots hook output so later pending and batch mutation cannot change stored batches", async () => {
    const { scope, context } = await createContext();
    const owner = reactivity.effectScope();
    try {
      const seen: string[][] = [];
      owner.run(() =>
        context.hooks.batch.use((messages, next) => {
          seen.push(messages.map(textOf));
          return next(messages.filter((item) => textOf(item) !== "drop"));
        }),
      );

      context.pending.messages.push(message("keep"), message("drop"));
      const batch = context.batch();
      expect(seen).toEqual([["keep", "drop"]]);
      expect(batch.messages.map(textOf)).toEqual(["keep"]);

      const fromRead = [];
      for await (const entry of context.readBackward()) fromRead.push(entry);
      (fromRead[0]!.messages as unknown as Array<InstanceType<LlmModule["Message"]>>).push(
        message("late"),
      );
      const nextBatch = context.batch();
      expect(nextBatch.index).toBe(1);
      expect(nextBatch.messages).toEqual([]);

      const again = [];
      for await (const entry of context.readBackward()) again.push(entry);
      expect(again[1]!.index).toBe(0);
      expect(again[1]!.messages.map(textOf)).toEqual(["keep"]);
    } finally {
      owner.stop();
      scope.dispose();
    }
  });

  it("only applies batch contributions while their registering scope is active", async () => {
    const { scope, context } = await createContext();
    try {
      const addMarker: Parameters<typeof context.hooks.batch.use>[0] = (messages, next) =>
        next([...messages, message("scoped marker")]);
      expect(() => context.hooks.batch.use(addMarker)).toThrow("requires an active EffectScope");

      const contributor = scope.createChild();
      contributor.run(() => context.hooks.batch.use(addMarker));
      context.pending.messages.push(message("first"));
      expect(context.batch().messages.map(textOf)).toEqual(["first", "scoped marker"]);

      contributor.dispose();
      context.pending.messages.push(message("second"));
      expect(context.batch().messages.map(textOf)).toEqual(["second"]);
    } finally {
      scope.dispose();
    }
  });

  it("tracks pending mutations through the shallow reactive array", async () => {
    const { scope, context } = await createContext();
    try {
      const lengths: number[] = [];
      const stop = reactivity.watchSyncEffect(() => {
        lengths.push(context.pending.messages.length);
      });

      context.pending.messages.push(message("a"));
      context.pending.messages.push(message("b"));
      context.pending.messages.splice(0, 1);
      context.pending.messages[0] = message("c");
      stop();
      context.pending.messages.push(message("d"));

      expect(lengths).toEqual([0, 1, 2, 1]);
      expect(context.pending.messages.map(textOf)).toEqual(["c", "d"]);
    } finally {
      scope.dispose();
    }
  });

  it("does not keep a batch contribution whose scope stops during publication", async () => {
    const { scope, context } = await createContext([message("pending message")]);
    try {
      const contributor = scope.createChild();
      let sawContribution = false;
      scope.run(() => {
        reactivity.watchSyncEffect(() => {
          if (context.hooks.batch.run([], (messages) => ({ index: 0, messages })).messages.length > 0) {
            sawContribution = true;
            contributor.dispose();
          }
        });
      });

      contributor.run(() =>
        context.hooks.batch.use((messages, next) => next([...messages, message("scoped marker")])),
      );

      expect(sawContribution).toBe(true);
      expect(contributor.isDisposed).toBe(true);
      expect(context.batch().messages.map(textOf)).toEqual(["pending message"]);
    } finally {
      scope.dispose();
    }
  });

  it("persists pending.meta, moves it into batch.meta on batch(), restores it on unbatch(), and preserves it on clone()", async () => {
    const field = contextModule.BatchMeta.defineField("test:context:pending-meta", z.string());
    const artifacts = join(process.cwd(), "temp", "artifacts");
    mkdirSync(artifacts, { recursive: true });
    const directory = mkdtempSync(join(artifacts, "context-pending-meta-"));
    const path = join(directory, "context.db");
    try {
      const writer = await createContext([message("hello")], path, "meta-session");
      try {
        writer.context.pending.meta.set(field, "v1");
        expect(writer.context.pending.meta.get(field)).toBe("v1");
        await writer.scope.get(sqlite.SqliteService).flush();
      } finally {
        await writer.scope.get(sqlite.SqliteService).close();
        writer.scope.dispose();
      }

      const reader = await createContext(undefined, path, "meta-session");
      try {
        expect(reader.context.pending.index).toBe(0);
        expect(reader.context.pending.meta.get(field)).toBe("v1");

        const fullCloneId = await reader.context.clone();

        const batch = reader.context.batch();
        expect(batch.index).toBe(0);
        expect(batch.meta.get(field)).toBe("v1");
        expect(reader.context.pending.index).toBe(1);
        expect(reader.context.pending.meta.get(field)).toBeUndefined();

        await reader.context.unbatch();
        expect(reader.context.pending.index).toBe(0);
        expect(reader.context.pending.meta.get(field)).toBe("v1");

        const pendingCursorCloneId = await reader.context.clone({ batchIndex: 0 });
        const root = di.Scope.createRoot();
        root.provideAll([
          di.createDescriptor(sqlite.SqliteService, { path }),
          linkedTree.LinkedTree,
        ]);
        const forkA = root.createChild({ id: fullCloneId });
        forkA.provide(contextModule.Context);
        const forkB = root.createChild({ id: pendingCursorCloneId });
        forkB.provide(contextModule.Context);
        await root.ready();
        try {
          expect(forkA.get(contextModule.Context).pending.meta.get(field)).toBe("v1");
          expect(forkB.get(contextModule.Context).pending.meta.get(field)).toBe("v1");
        } finally {
          await root.get(sqlite.SqliteService).close();
          root.dispose();
        }
      } finally {
        await reader.scope.get(sqlite.SqliteService).close();
        reader.scope.dispose();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
