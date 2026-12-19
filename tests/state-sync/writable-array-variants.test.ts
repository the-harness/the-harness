import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { createDescriptor, Scope } from "../../packages/di/src/index.ts";
import {
  defaultDeserialize,
  defineStateSyncContract,
  stateSync,
  StateSyncClientService,
  StateSyncServerService,
  SyncedArrayHost,
} from "../../packages/state-sync/src/index.ts";
import {
  dispatchServerCall,
  dispatchServerStream,
  RootServerTransport,
  ServerTransport,
  TransportClient,
  type TransportCallOptions,
} from "../../packages/transport/src/index.ts";
import { ExtensibleVariants, variant } from "../../packages/variants/src/index.ts";

class PathRef extends ExtensibleVariants {
  declare readonly target: string;
  declare readonly path: string;
}
variant("tests:state-sync:path-ref")(PathRef as never);

class VariantEntry extends ExtensibleVariants {
  declare readonly id: string;
  declare readonly label: string;
}
variant("tests:state-sync:variant-entry")(VariantEntry as never);

interface SyncedFolderItem {
  readonly id: string;
  readonly name: string;
  readonly folders: readonly PathRef[];
  readonly digest?: Uint8Array;
}

const SyncedFolderItemSchema: z.ZodType<SyncedFolderItem> = z.object({
  id: z.string(),
  name: z.string(),
  folders: z.array(PathRef.schema()),
  digest: z.instanceof(Uint8Array).optional(),
});

class InMemoryTransportClient extends TransportClient {
  private readonly server: RootServerTransport;

  constructor(server: RootServerTransport) {
    super();
    this.server = server;
  }

  override call(route: string, options?: TransportCallOptions) {
    return dispatchServerCall(this.server, route, options);
  }

  override stream(route: string, options?: TransportCallOptions) {
    return dispatchServerStream(this.server, route, options);
  }
}

describe("writable SyncedArray with ExtensibleVariants over StateSyncServerService", () => {
  it("supports add, no-op cache hit, update, splice, and round-trip without double deserialization", async () => {
    const contract = defineStateSyncContract("variant-array-test", {
      items: stateSync.array(SyncedFolderItemSchema, { writable: true }),
    });

    const serverScope = Scope.createRoot({ id: "sync-server" });
    serverScope.provideAll([
      [ServerTransport, RootServerTransport],
      StateSyncServerService,
    ]);

    const observedRawWireItems: unknown[] = [];
    const host = serverScope.run(
      () =>
        new SyncedArrayHost<SyncedFolderItem>([], {
          deserialize: (raw) => {
            observedRawWireItems.push(raw);
            return SyncedFolderItemSchema.parse(defaultDeserialize(raw));
          },
        }),
    );

    const emittedFrames: Array<{ rev: number; opCount: number; opId?: string }> = [];
    const unsubscribe = host.subscribe((frame) => {
      emittedFrames.push({ rev: frame.rev, opCount: frame.ops.length, opId: frame.opId });
    });

    serverScope.run(() => {
      serverScope.get(StateSyncServerService).useHandlers(contract, {
        items: () => host,
      });
    });

    const rootTransport = serverScope.get(ServerTransport) as RootServerTransport;
    const createClient = (id: string) => {
      const scope = Scope.createRoot({ id });
      scope.provideAll([
        [TransportClient, createDescriptor(InMemoryTransportClient, rootTransport)],
        StateSyncClientService,
      ]);
      const client = scope.run(() => scope.get(StateSyncClientService).use(contract).items);
      return { scope, client };
    };

    const clientA = createClient("client-a");
    const clientB = createClient("client-b");

    try {
      await expect.poll(() => clientA.client.synced && clientB.client.synced).toBe(true);

      // 1. Add item containing ExtensibleVariants + Uint8Array from clientA.
      const folder1 = PathRef.create({ target: "h_1", path: "/repo/a" });
      const item1: SyncedFolderItem = {
        id: "w1",
        name: "Alpha",
        folders: [folder1],
        digest: new Uint8Array([1, 2, 3]),
      };
      clientA.client.items.push(item1);

      await expect.poll(() => host.rev).toBe(1);
      await expect.poll(() => clientB.client.items.length).toBe(1);

      // Server deserialize received true wire format ($variants / $bytes), NOT pre-deserialized instances.
      expect(observedRawWireItems).toHaveLength(1);
      expect(observedRawWireItems[0]).toEqual({
        id: "w1",
        name: "Alpha",
        folders: [{ $variants: ["tests:state-sync:path-ref"], target: "h_1", path: "/repo/a" }],
        digest: { $bytes: Buffer.from([1, 2, 3]).toString("base64") },
      });

      const hostItem1 = host.items[0]!;
      expect(hostItem1.folders[0]).toBeInstanceOf(PathRef);
      expect(hostItem1.digest).toBeInstanceOf(Uint8Array);
      expect(Array.from(hostItem1.digest!)).toEqual([1, 2, 3]);
      expect(clientB.client.items[0]?.folders[0]).toBeInstanceOf(PathRef);
      expect(clientB.client.items[0]?.folders[0]?.path).toBe("/repo/a");
      expect(Array.from(clientB.client.items[0]?.digest ?? [])).toEqual([1, 2, 3]);
      // Originating client preserves object identity via caching codec.
      await expect.poll(() => clientA.client.pendingCount).toBe(0);
      expect(clientA.client.items[0]).toBe(item1);

      // 2. No-op update with identical wire payload (new JS objects) hits host makeCachingCodec via isWireEqual:
      //    does NOT deserialize again, does NOT bump rev, and preserves hostItem1 reference.
      const prevDeserializeCount = observedRawWireItems.length;
      const frameCountBeforeNoop = emittedFrames.length;
      clientA.client.items[0] = {
        id: "w1",
        name: "Alpha",
        folders: [PathRef.create({ target: "h_1", path: "/repo/a" })],
        digest: new Uint8Array([1, 2, 3]),
      };
      await expect.poll(() => emittedFrames.length).toBe(frameCountBeforeNoop + 1);
      expect(emittedFrames.at(-1)).toMatchObject({ rev: 1, opCount: 0 });
      expect(host.rev).toBe(1);
      expect(host.items[0]).toBe(hostItem1);
      expect(observedRawWireItems).toHaveLength(prevDeserializeCount);

      // 3. Real update modifying the ExtensibleVariants entry propagates to host and clientB.
      clientA.client.items[0] = {
        id: "w1",
        name: "Alpha Renamed",
        folders: [
          PathRef.create({ target: "h_1", path: "/repo/a" }),
          PathRef.create({ target: "h_2", path: "/repo/b" }),
        ],
        digest: new Uint8Array([4, 5]),
      };
      await expect.poll(() => host.rev).toBe(2);
      await expect
        .poll(() => clientB.client.items[0]?.folders.map((f) => `${f.target}:${f.path}`))
        .toEqual(["h_1:/repo/a", "h_2:/repo/b"]);
      expect(host.items[0]?.folders[1]).toBeInstanceOf(PathRef);
      expect(clientB.client.items[0]?.folders[1]).toBeInstanceOf(PathRef);
      expect(Array.from(clientB.client.items[0]?.digest ?? [])).toEqual([4, 5]);

      // 4. Splice (insert + reorder + delete) round-trips cleanly across host and peer client.
      const item2: SyncedFolderItem = {
        id: "w2",
        name: "Beta",
        folders: [PathRef.create({ target: "h_2", path: "/beta" })],
      };
      const item3: SyncedFolderItem = {
        id: "w3",
        name: "Gamma",
        folders: [PathRef.create({ target: "h_3", path: "/gamma" })],
      };
      clientA.client.items.splice(0, 0, item2, item3);
      await expect.poll(() => host.items.map((item) => item.id)).toEqual(["w2", "w3", "w1"]);
      await expect.poll(() => clientB.client.items.map((item) => item.id)).toEqual([
        "w2",
        "w3",
        "w1",
      ]);

      // Replace w3 with removed + move w1 to front.
      const currentW1 = clientB.client.items[2]!;
      const currentW2 = clientB.client.items[0]!;
      clientB.client.items.splice(0, 3, currentW1, currentW2);
      await expect.poll(() => host.items.map((item) => item.id)).toEqual(["w1", "w2"]);
      await expect.poll(() => clientA.client.items.map((item) => item.id)).toEqual(["w1", "w2"]);
      expect(clientA.client.items[0]?.folders[0]).toBeInstanceOf(PathRef);
      expect(clientA.client.items[1]?.folders[0]).toBeInstanceOf(PathRef);
    } finally {
      unsubscribe();
      clientA.scope.dispose();
      clientB.scope.dispose();
      serverScope.dispose();
    }
  });

  it("round-trips top-level ExtensibleVariants items and preserves host cache on identical updates", async () => {
    const contract = defineStateSyncContract("top-level-variant-array", {
      items: stateSync.array(VariantEntry.schema(), { writable: true }),
    });

    const serverScope = Scope.createRoot({ id: "top-level-server" });
    serverScope.provideAll([
      [ServerTransport, RootServerTransport],
      StateSyncServerService,
    ]);
    const host = serverScope.run(() => new SyncedArrayHost<VariantEntry>([]));
    serverScope.run(() => {
      serverScope.get(StateSyncServerService).useHandlers(contract, { items: () => host });
    });

    const rootTransport = serverScope.get(ServerTransport) as RootServerTransport;
    const clientScope = Scope.createRoot({ id: "top-level-client" });
    clientScope.provideAll([
      [TransportClient, createDescriptor(InMemoryTransportClient, rootTransport)],
      StateSyncClientService,
    ]);
    const client = clientScope.run(() => clientScope.get(StateSyncClientService).use(contract).items);

    try {
      await expect.poll(() => client.synced).toBe(true);

      client.items.push(VariantEntry.create({ id: "v1", label: "one" }));
      await expect.poll(() => host.rev).toBe(1);
      const stored = host.items[0]!;
      expect(stored).toBeInstanceOf(VariantEntry);
      expect(stored.label).toBe("one");

      // Wire-equal replacement must reuse the host instance and keep rev at 1.
      client.items[0] = VariantEntry.create({ id: "v1", label: "one" });
      await expect.poll(() => client.pendingCount).toBe(0);
      expect(host.rev).toBe(1);
      expect(host.items[0]).toBe(stored);

      // Changed label updates to a new VariantEntry instance.
      client.items[0] = VariantEntry.create({ id: "v1", label: "two" });
      await expect.poll(() => host.rev).toBe(2);
      expect(host.items[0]).toBeInstanceOf(VariantEntry);
      expect(host.items[0]?.label).toBe("two");
    } finally {
      clientScope.dispose();
      serverScope.dispose();
    }
  });
});
