import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type LinkedTreeModule = typeof import("../../packages/linked-tree/src/index.ts");
type SqliteModule = typeof import("../../packages/sqlite/src/index.ts");

let harness: HarnessModules;
let di: DiModule;
let linkedTree: LinkedTreeModule;
let sqlite: SqliteModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  [di, linkedTree, sqlite] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<LinkedTreeModule>("/packages/linked-tree/src/index.ts"),
    harness.load<SqliteModule>("/packages/sqlite/src/index.ts"),
  ]);
});

const tempDirs: string[] = [];

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "harness-linked-tree-"));
  tempDirs.push(dir);
  return join(dir, "tree.db");
}

async function openTree(path: string) {
  const scope = di.Scope.createRoot();
  scope.provideAll([di.createDescriptor(sqlite.SqliteService, { path }), linkedTree.LinkedTree]);
  const tree = scope.get(linkedTree.LinkedTree) as InstanceType<LinkedTreeModule["LinkedTree"]>;
  const sqliteService = scope.get(sqlite.SqliteService);
  await scope.ready();
  return {
    scope,
    tree,
    async close() {
      await sqliteService.close();
      scope.dispose();
    },
  };
}

async function branchOf<T, S>(
  tree: InstanceType<LinkedTreeModule["LinkedTree"]>,
  id: string,
  state: S,
) {
  return ((await tree.open(id)) ?? (await tree.create(id, null, state))) as InstanceType<
    LinkedTreeModule["TreeBranch"]
  > & { append(value: T, state: S): unknown; readonly state: S };
}

async function values(
  pages: AsyncIterable<readonly { value: unknown }[]>,
): Promise<unknown[]> {
  const out: unknown[] = [];
  for await (const page of pages) {
    for (const node of page) out.push(node.value);
  }
  return out;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("linked tree branches", () => {
  it.each(["missing head", "missing ancestor", "cycle", "invalid index"])(
    "rejects %s before publishing a recovered branch",
    async (corruption) => {
      const path = tempDb();
      const writer = await openTree(path);
      const broken = await branchOf(writer.tree, "broken", 0);
      const root = broken.append("root", 1);
      const head = broken.append("head", 2);
      (await branchOf(writer.tree, "healthy", 0)).append("kept", 1);
      await writer.close();
      const disk = new DatabaseSync(path);
      try {
        if (corruption === "cycle") {
          disk.prepare("UPDATE tree_nodes SET parent_id = ? WHERE id = ?").run(head.id, root.id);
        } else if (corruption === "invalid index") {
          disk.prepare("UPDATE tree_nodes SET idx = 9 WHERE id = ?").run(head.id);
        } else {
          disk
            .prepare("DELETE FROM tree_nodes WHERE id = ?")
            .run(corruption === "missing head" ? head.id : root.id);
        }
      } finally {
        disk.close();
      }
      const reader = await openTree(path);
      try {
        const drain = async () => {
          const branch = await reader.tree.open("broken");
          if (!branch) return;
          for await (const _node of branch.readBackward()) {
            // drain to validate ancestor chain
          }
        };
        if (corruption === "missing head") {
          await expect(reader.tree.open("broken")).rejects.toThrow(
            /cycle|missing|parent index/,
          );
          await expect(branchOf(reader.tree, "broken", 3)).rejects.toThrow();
        } else {
          await expect(drain()).rejects.toThrow(/cycle|missing|parent index/);
        }
        expect((await reader.tree.open("healthy"))?.head?.value).toBe("kept");
        const [row] = await reader.scope
          .get(sqlite.SqliteService)
          .read<{ head_node_id: string }>(
            "SELECT head_node_id FROM tree_branches WHERE id = 'broken'",
          );
        expect(row?.head_node_id).toBe(head.id);
      } finally {
        await reader.close();
      }
    },
  );

  it("does not replace a fork when its ID is reused after reopening", async () => {
    const dbPath = tempDb();
    const first = await openTree(dbPath);
    try {
      const branch = await branchOf(first.tree, "parent", 0);
      branch.append("parent message", 1);
      (await first.tree.create("fork", branch.head, 2)).append("fork message", 3);
      await expect(first.tree.create("fork", branch.head, 4)).rejects.toThrow('Branch "fork" already exists');
    } finally {
      await first.close();
    }

    const reopened = await openTree(dbPath);
    try {
      const branch = await branchOf(reopened.tree, "parent", 0);
      await expect(reopened.tree.create("fork", branch.head, 5)).rejects.toThrow('Branch "fork" already exists');
      const existing = await reopened.tree.open("fork");
      expect(existing?.state).toBe(3);
      expect(existing?.head?.value).toBe("fork message");
    } finally {
      await reopened.close();
    }
  });

  it("persists successive rewinds through uncached ancestors after reopening", async () => {
    const dbPath = tempDb();
    const first = await openTree(dbPath);
    try {
      const branch = await branchOf(first.tree, "rewind", 0);
      branch.append("first", 1);
      branch.append("second", 2);
      branch.append("third", 3);
    } finally {
      await first.close();
    }

    const second = await openTree(dbPath);
    try {
      const branch = await branchOf(second.tree, "rewind", 0);
      const pages = await Array.fromAsync(branch.readBackward());
      const nodes = pages.flat();
      branch.reset(nodes[2]!, 1);
      expect(branch.head?.value).toBe("first");
    } finally {
      await second.close();
    }

    const third = await openTree(dbPath);
    try {
      const branch = await third.tree.open("rewind");
      expect(branch?.state).toBe(1);
      expect(await values(branch!.readBackward())).toEqual(["first"]);
    } finally {
      await third.close();
    }
  });

  it("shares one writer between concurrent opens of a persisted branch", async () => {
    const dbPath = tempDb();
    const first = await openTree(dbPath);
    try {
      (await branchOf(first.tree, "concurrent", 0)).append("first", 1);
    } finally {
      await first.close();
    }

    const second = await openTree(dbPath);
    try {
      const [left, right] = await Promise.all([
        second.tree.open("concurrent"),
        second.tree.open("concurrent"),
      ]);
      expect(left).toBeDefined();
      expect(left).toBe(right);
      left!.append("second", 2);
      right!.append("third", 3);
    } finally {
      await second.close();
    }

    const third = await openTree(dbPath);
    try {
      const branch = await third.tree.open("concurrent");
      expect(branch?.state).toBe(3);
      expect(await values(branch!.readBackward())).toEqual(["third", "second", "first"]);
    } finally {
      await third.close();
    }
  });

  it("reopens a branch using the default undefined state", async () => {
    const dbPath = tempDb();
    const written = await openTree(dbPath);
    try {
      const branch = await branchOf(written.tree, "without-state", undefined);
      branch.append("message", undefined);
    } finally {
      await written.close();
    }

    const reopened = await openTree(dbPath);
    try {
      const branch = await reopened.tree.open("without-state");
      expect(branch?.state).toBeUndefined();
      expect(branch?.head?.value).toBe("message");
    } finally {
      await reopened.close();
    }
  });

  it("appends, rewinds and forks immutable branches without losing history", async () => {
    const dbPath = tempDb();
    const opened = await openTree(dbPath);
    try {
      const main = await branchOf(opened.tree, "main", { step: 0 });
      const a = main.append("a", { step: 1 });
      const b = main.append("b", { step: 2 });
      const c = main.append("c", { step: 3 });

      expect(main.head).toBe(c);
      expect([a.index, b.index, c.index]).toEqual([0, 1, 2]);
      expect(await values(main.readBackward())).toEqual(["c", "b", "a"]);
      expect(main.state).toEqual({ step: 3 });

      const fork = await opened.tree.create("fork", b, { step: 20 });
      expect(fork.head).toBe(b);
      expect(fork.state).toEqual({ step: 20 });
      const d = fork.append("d", { step: 21 });
      expect(d.index).toBe(2);
      expect(await values(fork.readBackward())).toEqual(["d", "b", "a"]);
      expect(await values(main.readBackward())).toEqual(["c", "b", "a"]);
      expect(main.state).toEqual({ step: 3 });

      main.reset(b, { step: 4 });
      expect(main.head).toBe(b);
      expect(main.state).toEqual({ step: 4 });
      main.reset(a, { step: 5 });
      expect(main.head).toBe(a);
      main.reset(null, { step: 7 });
      expect(main.head).toBeNull();
    } finally {
      await opened.close();
    }
  });

  it("loads a long history in pages", async () => {
    const dbPath = tempDb();
    const first = await openTree(dbPath);
    let headId = "";
    try {
      const branch = await branchOf(first.tree, "long", 0);
      for (let i = 0; i < 70; i++) {
        headId = branch.append(`node-${i}`, i + 1).id;
      }
    } finally {
      await first.close();
    }

    const second = await openTree(dbPath);
    try {
      const branch = await second.tree.open("long");
      expect(branch).toBeDefined();
      expect(branch!.head!.id).toBe(headId);
      expect(branch!.head!.index).toBe(69);
      expect(branch!.state).toBe(70);

      const reversed = await values(branch!.readBackward());
      expect(reversed).toHaveLength(70);
      expect(reversed[0]).toBe("node-69");
      expect(reversed[69]).toBe("node-0");
    } finally {
      await second.close();
    }
  });

  it("persists branch state and node updates across reopen", async () => {
    const dbPath = tempDb();
    const first = await openTree(dbPath);
    const branch = await branchOf(first.tree, "persisted", { label: "start" });
    const prefix = branch.append({ text: "prefix" }, { label: "prefix" });
    const a = branch.append({ text: "one" }, { label: "a" });
    const head = branch.append({ text: "two" }, { label: "b" });
    const fork = await first.tree.create("snapshot", branch.head, branch.state);
    branch.reset(prefix, { label: "rewound" });
    const c = branch.append({ text: "replacement" }, { label: "c" });
    const [updated] = await Array.fromAsync(branch.readBackward());
    expect(updated!.map((node) => node.value)).toEqual([
      { text: "replacement" },
      { text: "prefix" },
    ]);
    expect(updated![0]).toBe(c);
    expect(updated![1]).toBe(prefix);
    expect(fork.head).toBe(head);
    const [forked] = await Array.fromAsync(fork.readBackward());
    expect(forked![1]).toBe(a);
    await first.close();

    const second = await openTree(dbPath);
    try {
      const reopened = await second.tree.open("persisted");
      expect(reopened!.state).toEqual({ label: "c" });
      const reversed = await values(reopened!.readBackward());
      expect(reversed).toEqual([{ text: "replacement" }, { text: "prefix" }]);
    } finally {
      await second.close();
    }
  });

  it("amends the head in place and copies it when another open branch shares it", async () => {
    const dbPath = tempDb();
    const first = await openTree(dbPath);
    const branch = await branchOf(first.tree, "main", undefined);
    branch.append({ text: "one" }, undefined);
    const head = branch.append({ text: "draft" }, undefined);

    const same = branch.amend({ text: "draft+" });
    expect(same.id).toBe(head.id);
    expect(branch.head).toBe(same);
    expect(await values(branch.readBackward())).toEqual([{ text: "draft+" }, { text: "one" }]);

    const fork = await first.tree.create("fork", branch.head, undefined);
    const copied = branch.amend({ text: "final" });
    expect(copied.id).not.toBe(head.id);
    expect(copied.index).toBe(head.index);
    expect(fork.head).toBe(same);
    expect(await values(fork.readBackward())).toEqual([{ text: "draft+" }, { text: "one" }]);
    await first.close();

    const second = await openTree(dbPath);
    try {
      const main = await second.tree.open("main");
      expect(await values(main!.readBackward())).toEqual([{ text: "final" }, { text: "one" }]);
      const reopenedFork = await second.tree.open("fork");
      expect(await values(reopenedFork!.readBackward())).toEqual([{ text: "draft+" }, { text: "one" }]);
    } finally {
      await second.close();
    }
  });

  it("deletes branches and collects nodes unreachable from remaining branches", async () => {
    const dbPath = tempDb();
    const writer = await openTree(dbPath);
    let sharedIds: string[];
    try {
      const main = await branchOf(writer.tree, "main", 0);
      const a = main.append("a", 1);
      const b = main.append("b", 2);
      const c = main.append("c", 3);
      sharedIds = [a.id, b.id, c.id];

      const child = await writer.tree.create("child", b, 10);
      const d = child.append("d", 11);
      const e = child.append("e", 12);
      expect(await writer.tree.open("child")).toBeDefined();

      writer.tree.deleteBranch("child");
      expect(await writer.tree.open("child")).toBeUndefined();
      expect(await values(main.readBackward())).toEqual(["c", "b", "a"]);

      const sqliteService = writer.scope.get(sqlite.SqliteService);
      const nodes = await sqliteService.read<{ id: string }>("SELECT id FROM tree_nodes");
      expect(new Set(nodes.map((node) => node.id))).toEqual(new Set(sharedIds));
      expect(nodes.map((node) => node.id)).not.toContain(d.id);
      expect(nodes.map((node) => node.id)).not.toContain(e.id);
    } finally {
      await writer.close();
    }

    const reopened = await openTree(dbPath);
    try {
      expect(await reopened.tree.open("child")).toBeUndefined();
      const main = await reopened.tree.open("main");
      expect(await values(main!.readBackward())).toEqual(["c", "b", "a"]);

      reopened.tree.deleteBranch("main");
      expect(await reopened.tree.open("main")).toBeUndefined();
      const sqliteService = reopened.scope.get(sqlite.SqliteService);
      expect(await sqliteService.read("SELECT id FROM tree_nodes")).toEqual([]);
    } finally {
      await reopened.close();
    }
  });

  it("keeps unopened branches intact when deleting a branch after restart", async () => {
    const dbPath = tempDb();
    const writer = await openTree(dbPath);
    let forkHead = "";
    try {
      const main = await branchOf(writer.tree, "main", 0);
      main.append("one", 1);
      const two = main.append("two", 2);
      const fork = await writer.tree.create("fork", two, 3);
      forkHead = fork.append("fork-only", 4).id;
    } finally {
      await writer.close();
    }

    const reopened = await openTree(dbPath);
    try {
      reopened.tree.deleteBranch("main");
      expect(await reopened.tree.open("main")).toBeUndefined();
      const fork = await reopened.tree.open("fork");
      expect(fork?.head?.id).toBe(forkHead);
      expect(await values(fork!.readBackward())).toEqual(["fork-only", "two", "one"]);
      const nodes = await reopened.scope.get(sqlite.SqliteService).read<{ id: string }>(
        "SELECT id FROM tree_nodes",
      );
      expect(nodes.map((node) => node.id)).toContain(forkHead);
      expect(nodes).toHaveLength(3);
    } finally {
      await reopened.close();
    }
  });
});
