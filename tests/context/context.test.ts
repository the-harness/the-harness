import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import * as contextModule from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as linkedTree from "../../packages/linked-tree/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as reactivity from "reactivity";
type ContextModule = typeof import("../../packages/context/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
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
    context.pending.push(...initialPending);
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
      source.pending.push(message("first"), message("second"));
      source.commit();
      const at = 1;
      const liveId = await source.clone(at);
      owner.dispose();
      await expect(source.clone(at)).rejects.toThrow(
        'Context "source-context" is disposed',
      );
      await expect(source.clone(0)).rejects.toThrow(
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
      const entries = await Array.fromAsync(copy.readBackward());
      expect(entries.map(({ message }) => textOf(message))).toEqual(["first"]);
    } finally {
      root.dispose();
      await database.close();
    }
  });

  it("stops persisting pending and state edits once the context is disposed", async () => {
    const field = contextModule.ContextState.defineField("test:context:after-dispose", z.string());
    const root = di.Scope.createRoot();
    root.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
      linkedTree.LinkedTree,
    ]);
    const database = root.get(sqlite.SqliteService);
    try {
      const owner = root.createChild({ id: "disposed-writer" });
      owner.provide(contextModule.Context);
      const context = owner.get(contextModule.Context);
      await owner.ready();
      context.pending.push(message("kept"));
      owner.dispose();
      context.pending.push(message("late"));
      context.state.set(field, "late");
      await database.flush();
      const [row] = await database.read<{ state: string }>(
        "SELECT state FROM tree_branches WHERE id = 'disposed-writer'",
      );
      const persisted = JSON.parse(row!.state) as { pending: unknown[]; state: object };
      expect(persisted.pending).toHaveLength(1);
      expect(persisted.state).toEqual({});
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
    const field = contextModule.ContextState.defineField(
      "test:context:fork-label",
      z.string(),
    );
    const history = (context: InstanceType<ContextModule["Context"]>) =>
      Array.fromAsync(context.readBackward(), ({ message }) => textOf(message));
    let copyId: string;
    let cutId: string;
    try {
      const { context, scope } = await createContext([message("one")], path, "source");
      try {
        context.state.set(field, "before fork");
        context.commit();
        context.pending.push(message("two"), message("three"));
        context.commit();
        context.pending.push(message("queued"));

        copyId = await context.clone();
        const copyScope = scope.createChild({ id: copyId });
        copyScope.provide(contextModule.Context);
        const copy = copyScope.get(contextModule.Context);
        await copyScope.ready();
        context.state.set(field, "source");
        expect(copy.state.get(field)).toBe("before fork");
        copy.state.set(field, "copy");
        copy.pending.splice(0, 1, message("copy pending"));

        cutId = await copy.clone(2);
        await copy.reset(1);
        copy.state.set(field, "later");
        copy.commit();
        expect(await history(context)).toEqual(["three", "two", "one"]);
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
        await reader.scope.ready();
        expect(await history(reader.context)).toEqual(["three", "two", "one"]);
        expect(reader.context.state.get(field)).toBe("source");
        expect(reader.context.pending.map(textOf)).toEqual(["queued"]);
        expect(await history(copy)).toEqual(["copy pending", "one"]);
        expect(copy.state.get(field)).toBe("later");
        expect(await history(cut)).toEqual(["two", "one"]);
        expect(cut.state.get(field)).toBe("before fork");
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
    const directory = mkdtempSync(join(artifacts, "context-state-variants-"));
    const path = join(directory, "context.db");
    const field = contextModule.ContextState.defineField(
      "test:context:messages",
      z.object({ messages: z.array(llm.Message.schema()) }),
    );
    try {
      const writer = await createContext([message("first message")], path, "persisted");
      try {
        writer.context.state.set(field, { messages: [message("nested message")] });
        writer.context.commit();
      } finally {
        await writer.scope.get(sqlite.SqliteService).close();
        writer.scope.dispose();
      }
      const reader = await createContext(undefined, path, "persisted");
      try {
        const nested = reader.context.state.get(field)?.messages[0];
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
        writer.context.commit();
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
          expect(reader.context.length).toBe(0);
          expect(reader.context.pending.map(textOf)).toEqual(["keep"]);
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

  it("persists pending edits from a synchronous observer during batch", async () => {
    const artifacts = join(process.cwd(), "temp", "artifacts");
    mkdirSync(artifacts, { recursive: true });
    const directory = mkdtempSync(join(artifacts, "context-pending-observer-"));
    const path = join(directory, "context.db");
    try {
      const writer = await createContext([message("original")], path, "persisted");
      try {
        const observed = message("observed");
        const pending = writer.context.pending;
        const stop = reactivity.watchSyncEffect(() => {
          if (pending.length === 0) pending.splice(0, 0, observed);
        });
        try {
          writer.context.commit();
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
        expect(reader.context.length).toBe(1);
        expect(reader.context.pending.map(textOf)).toEqual(["observed"]);
      } finally {
        await reader.scope.get(sqlite.SqliteService).close();
        reader.scope.dispose();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("batches pending messages through the hook and reads them back newest first", async () => {
    const { scope, context } = await createContext([message("m1"), message("m2")]);
    try {
      context.pending.push(message("m3"));

      const first = context.commit();
      expect(first.map(textOf)).toEqual(["m1", "m2", "m3"]);
      expect(context.pending).toEqual([]);
      expect(context.length).toBe(3);

      context.pending.push(message("m4"));
      const second = context.commit();
      expect(second.map(textOf)).toEqual(["m4"]);
      expect(context.length).toBe(4);

      const seen: number[] = [];
      for await (const entry of context.readBackward()) {
        seen.push(entry.index);
      }
      expect(seen).toEqual([3, 2, 1, 0]);
    } finally {
      scope.dispose();
    }
  });

  it("tracks pending mutations through the shallow reactive array", async () => {
    const { scope, context } = await createContext();
    try {
      const lengths: number[] = [];
      const stop = reactivity.watchSyncEffect(() => {
        lengths.push(context.pending.length);
      });

      context.pending.push(message("a"));
      context.pending.push(message("b"));
      context.pending.splice(0, 1);
      context.pending[0] = message("c");
      stop();
      context.pending.push(message("d"));

      expect(lengths).toEqual([0, 1, 2, 1]);
      expect(context.pending.map(textOf)).toEqual(["c", "d"]);
    } finally {
      scope.dispose();
    }
  });

  it("persists state edits, reverts them on reset(), and preserves them on clone()", async () => {
    const field = contextModule.ContextState.defineField("test:context:pending-state", z.string());
    const artifacts = join(process.cwd(), "temp", "artifacts");
    mkdirSync(artifacts, { recursive: true });
    const directory = mkdtempSync(join(artifacts, "context-state-"));
    const path = join(directory, "context.db");
    try {
      const writer = await createContext([message("hello")], path, "meta-session");
      try {
        writer.context.state.set(field, "v1");
        expect(writer.context.state.get(field)).toBe("v1");
        await writer.scope.get(sqlite.SqliteService).flush();
      } finally {
        await writer.scope.get(sqlite.SqliteService).close();
        writer.scope.dispose();
      }

      const reader = await createContext(undefined, path, "meta-session");
      try {
        expect(reader.context.length).toBe(0);
        expect(reader.context.state.get(field)).toBe("v1");

        const fullCloneId = await reader.context.clone();

        const committed = reader.context.commit();
        expect(committed.length).toBe(1);
        expect(reader.context.length).toBe(1);
        expect(reader.context.state.get(field)).toBe("v1");
        const pendingCursorCloneId = await reader.context.clone(1);

        await reader.context.reset(0);
        expect(reader.context.length).toBe(0);
        expect(reader.context.state.get(field)).toBeUndefined();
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
          expect(forkA.get(contextModule.Context).state.get(field)).toBe("v1");
          expect(forkB.get(contextModule.Context).state.get(field)).toBe("v1");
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

  it("persists pending messages as ordinary pending until committed", async () => {
    const artifacts = join(process.cwd(), "temp", "artifacts");
    mkdirSync(artifacts, { recursive: true });
    const directory = mkdtempSync(join(artifacts, "context-pending-"));
    const path = join(directory, "context.db");
    try {
      const writer = await createContext(undefined, path, "pending-session");
      try {
        const { context } = writer;
        context.commit([message("base")]);
        const partial = message("partial");
        context.pending.push(partial);
        expect(context.head).not.toBe(partial);
        expect(textOf(context.head!)).toBe("base");
        expect(context.length).toBe(1);
        expect(
          await Array.fromAsync(context.readBackward(), ({ message }) => textOf(message)),
        ).toEqual(["base"]);
        await writer.scope.get(sqlite.SqliteService).flush();
      } finally {
        await writer.scope.get(sqlite.SqliteService).close();
        writer.scope.dispose();
      }

      const reader = await createContext(undefined, path, "pending-session");
      try {
        expect(reader.context.length).toBe(1);
        expect(textOf(reader.context.head!)).toBe("base");
        expect(reader.context.pending.map(textOf)).toEqual(["partial"]);
        const partial = reader.context.pending[0]!;
        const final = llm.UserMessage.create({
          id: partial.id,
          content: [llm.TextBlock.create({ text: "final" })],
        });
        reader.context.pending.splice(0, 1, final);
        reader.context.commit([final]);
        expect(reader.context.pending).toEqual([]);
        expect(reader.context.head).toBe(final);
        expect(reader.context.length).toBe(2);
        expect(
          await Array.fromAsync(reader.context.readBackward(), ({ message }) => textOf(message)),
        ).toEqual(["final", "base"]);
        await reader.scope.get(sqlite.SqliteService).flush();
      } finally {
        await reader.scope.get(sqlite.SqliteService).close();
        reader.scope.dispose();
      }

      const reloaded = await createContext(undefined, path, "pending-session");
      try {
        expect(reloaded.context.length).toBe(2);
        expect(reloaded.context.pending).toEqual([]);
        expect(textOf(reloaded.context.head!)).toBe("final");
      } finally {
        await reloaded.scope.get(sqlite.SqliteService).close();
        reloaded.scope.dispose();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("persists a state edit made after a commit without another pending change", async () => {
    const field = contextModule.ContextState.defineField("test:context:after-commit", z.string());
    const artifacts = join(process.cwd(), "temp", "artifacts");
    mkdirSync(artifacts, { recursive: true });
    const directory = mkdtempSync(join(artifacts, "context-state-after-commit-"));
    const path = join(directory, "context.db");
    try {
      const writer = await createContext([message("hello")], path, "after-commit");
      try {
        writer.context.commit();
        writer.context.state.set(field, "set after commit");
        await writer.scope.get(sqlite.SqliteService).flush();
      } finally {
        await writer.scope.get(sqlite.SqliteService).close();
        writer.scope.dispose();
      }

      const reader = await createContext(undefined, path, "after-commit");
      try {
        expect(reader.context.length).toBe(1);
        expect(reader.context.state.get(field)).toBe("set after commit");
      } finally {
        await reader.scope.get(sqlite.SqliteService).close();
        reader.scope.dispose();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("throws disposed rather than uninitialized on readBackward() and stops init when disposed mid-open", async () => {
    let releaseOpen!: () => void;
    const openGate = new Promise<void>((resolve) => {
      releaseOpen = resolve;
    });
    let createCalls = 0;

    const root = di.Scope.createRoot({ id: "disposed-init" });
    root.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
      linkedTree.LinkedTree,
    ]);
    const tree = root.get(linkedTree.LinkedTree);
    const origOpen = tree.open.bind(tree);
    const origCreate = tree.create.bind(tree);
    tree.open = async (id) => {
      await openGate;
      return origOpen(id);
    };
    tree.create = async (...args) => {
      createCalls += 1;
      return origCreate(...args);
    };
    try {
      const child = root.createChild({ id: "session-mid-open" });
      child.provide(contextModule.Context);
      const context = child.get(contextModule.Context);
      // Let onServiceInit enter tree.open before disposing.
      await Promise.resolve();
      await Promise.resolve();
      child.dispose();
      releaseOpen();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(createCalls).toBe(0);
      await expect(Array.fromAsync(context.readBackward())).rejects.toThrow(
        'Context "session-mid-open" is disposed',
      );
    } finally {
      await root.get(sqlite.SqliteService).close();
      root.dispose();
    }
  });

  it("does not run dependent setups against an uninitialized Context when init fails", async () => {
    const root = di.Scope.createRoot({ id: "failed-context-init" });
    root.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
      linkedTree.LinkedTree,
    ]);
    const tree = root.get(linkedTree.LinkedTree);
    tree.open = async () => {
      throw new Error("branch load failed");
    };
    const setupRuns: number[] = [];
    try {
      const child = root.createChild({ id: "session-failed-init" });
      child.provide(contextModule.Context);
      child.setup(() => {
        const context = di.inject(contextModule.Context);
        setupRuns.push(context.length);
        di.onServiceInit(async () => {
          await Array.fromAsync(context.readBackward());
        });
      });
      await expect(child.ready()).rejects.toThrow("branch load failed");
      await Promise.resolve();
      await Promise.resolve();
      expect(setupRuns).toEqual([]);
    } finally {
      await root.get(sqlite.SqliteService).close();
      root.dispose();
    }
  });
});
