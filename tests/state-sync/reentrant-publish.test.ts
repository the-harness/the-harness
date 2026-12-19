import { beforeAll, describe, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type StateSyncModule = typeof import("../../packages/state-sync/src/index.ts");
type ReactivityModule = typeof import("reactivity");

let harness: HarnessModules;
let di: DiModule;
let sync: StateSyncModule;
let reactivity: ReactivityModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  [di, sync, reactivity] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<StateSyncModule>("/packages/state-sync/src/index.ts"),
    harness.load<ReactivityModule>("/packages/state-sync/node_modules/reactivity/dist/index.js"),
  ]);
});

describe("state-sync re-entrant publication", () => {
  it("publishes an array write made by a listener after the frame that caused it", () => {
    const owner = di.Scope.createRoot();
    const host = owner.run(() => new sync.SyncedArrayHost([{ id: "a" }]))!;
    const frames: unknown[] = [];
    const snapshots: unknown[] = [];
    host.subscribe((frame) => {
      if (frame.ops.some((op) => op.type === "insert" && op.id === "b")) {
        host.items.push({ id: "c" });
        snapshots.push(host.snapshot());
      }
    });
    host.subscribe((frame) => frames.push(frame));
    try {
      const applied = host.apply({
        opId: "p1",
        ops: [{ type: "insert", id: "b", beforeId: null, item: { id: "b" } }],
      });
      expect(applied).toEqual({
        rev: 1,
        opId: "p1",
        ops: [{ type: "insert", id: "b", beforeId: null, item: { id: "b" } }],
      });
      expect(frames).toEqual([
        applied,
        { rev: 2, ops: [{ type: "insert", id: "c", beforeId: null, item: { id: "c" } }] },
      ]);
      expect(snapshots).toEqual([{ rev: 1, items: [{ id: "a" }, { id: "b" }] }]);
      expect(host.snapshot()).toEqual({ rev: 2, items: [{ id: "a" }, { id: "b" }, { id: "c" }] });
    } finally {
      owner.dispose();
    }
  });

  it("rejects an array patch applied while the host is publishing", () => {
    const owner = di.Scope.createRoot();
    const host = owner.run(() => new sync.SyncedArrayHost<{ id: string }>())!;
    const errors: unknown[] = [];
    host.subscribe(() => {
      try {
        host.apply({ opId: "nested", ops: [{ type: "remove", id: "a" }] });
      } catch (error) {
        errors.push(error);
      }
    });
    try {
      host.items.push({ id: "a" });
      expect(errors).toEqual([new Error("SyncedArrayHost cannot apply a patch while publishing")]);
      expect(host.items).toEqual([{ id: "a" }]);
    } finally {
      owner.dispose();
    }
  });

  it("publishes record and value writes made by listeners in order", () => {
    const owner = di.Scope.createRoot();
    const record = owner.run(() => new sync.SyncedRecordHost<string>())!;
    const value = owner.run(() => new sync.SyncedValueHost("initial"))!;
    const recordFrames: unknown[] = [];
    const valueFrames: unknown[] = [];
    record.subscribe((frame) => {
      if (frame.set?.["first"] !== undefined) record.items.set("second", "nested");
    });
    record.subscribe((frame) => recordFrames.push(frame));
    value.subscribe((frame) => {
      if (frame.value === "outer") value.value = "nested";
    });
    value.subscribe((frame) => valueFrames.push(frame.value));
    try {
      record.items.set("first", "outer");
      value.value = "outer";

      expect(recordFrames).toEqual([
        { type: "patch", set: { first: "outer" } },
        { type: "patch", set: { second: "nested" } },
      ]);
      expect(record.snapshot()).toEqual({ entries: { first: "outer", second: "nested" } });
      expect(valueFrames).toEqual(["outer", "nested"]);
      expect(value.snapshot()).toEqual({ value: "nested" });
    } finally {
      owner.dispose();
    }
  });

  it("sends a client write made while reconciling a server frame", async () => {
    const owner = di.Scope.createRoot();
    const host = owner.run(() => new sync.SyncedArrayHost([{ id: "a" }]))!;
    const client = owner.run(
      () =>
        new sync.SyncedArrayClient<{ id: string }>({
          send: (patch) => Promise.resolve().then(() => host.apply(patch)),
        }),
    )!;
    client.reset(host.snapshot());
    host.subscribe((frame) => client.receive(frame));
    owner.run(() =>
      reactivity.watch(
        () => client.items.length,
        () => {
          const ids = client.items.map(({ id }) => id);
          if (ids.includes("b") && !ids.includes("local")) client.items.push({ id: "local" });
        },
        { flush: "sync" },
      ),
    );
    try {
      host.items.push({ id: "b" });
      await expect.poll(() => host.items).toEqual([{ id: "a" }, { id: "b" }, { id: "local" }]);
      expect(client.items).toEqual(host.items);
    } finally {
      owner.dispose();
    }
  });
});
