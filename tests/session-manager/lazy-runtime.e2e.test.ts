import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brand } from "@harness/brand";
import { Scope, createDescriptor, inject, useSetup } from "../../packages/di/src/index.ts";
import { RpcClientService, RpcServerService, defineRpcContract } from "../../packages/rpc/src/index.ts";
import { SessionManager, type SessionId } from "../../packages/session-manager/src/index.ts";
import { SessionRuntime, SessionRuntimeManager } from "../../packages/session-runtime/src/index.ts";
import { SessionRuntimeRpcContract } from "../../packages/session-runtime/src/contract.ts";
import {
  useSessionRuntimeArchiveHook,
  useSessionRuntimeCreateHook,
  useSessionRuntimeRemoveHook,
  useSessionRuntimeRpcHandlers,
  useSessionRuntimeTransportHook,
} from "../../packages/session-runtime/src/setups.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";
import {
  RootServerTransport,
  ServerTransport,
  TransportClient,
} from "../../packages/transport/src/index.ts";
import { DirectTransportClient } from "../../packages/transport-direct/src/index.ts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { ref } from "reactivity";
import { z } from "zod";

const ProbeContract = defineRpcContract("test:lazy-runtime", {
  ping: {
    input: z.void(),
    output: z.string(),
  },
});

describe("lazy session runtime", () => {
  const dirs: string[] = [];

  afterEach(() => {
    vi.useRealTimers();
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function createTempDbPath(): string {
    const dir = mkdtempSync(join(tmpdir(), "lazy-session-runtime-"));
    dirs.push(dir);
    return join(dir, "state.db");
  }

  async function bootServer(dbPath: string) {
    const mounted: SessionId[] = [];

    const root = Scope.createRoot();
    root.provideAll([
      createDescriptor(SqliteService, { path: dbPath }),
      [ServerTransport, RootServerTransport],
      RpcServerService,
      RpcClientService,
      SessionManager,
      SessionRuntimeManager,
    ]);
    root.provide(
      TransportClient,
      createDescriptor(DirectTransportClient, root.get(ServerTransport)),
    );
    const manager = root.get(SessionManager);
    const runtimes = root.get(SessionRuntimeManager);
    root.setup(() => {
      useSessionRuntimeCreateHook();
      useSessionRuntimeArchiveHook();
      useSessionRuntimeRemoveHook();
      useSessionRuntimeRpcHandlers();
      useSessionRuntimeTransportHook();
      runtimes.hooks.setup.use(({ id }, next) => {
        useSetup(() => {
          mounted.push(id);
          inject(RpcServerService).useHandlers(ProbeContract, {
            ping: () => `pong:${id}`,
          });
        });
        next();
      });
    });
    await root.ready();
    return { root, manager, runtimes, mounted };
  }

  it("keeps persisted sessions cold on startup and activates on explicit RPC", async () => {
    const dbPath = createTempDbPath();
    const id = brand<SessionId>("cold-session-1");

    {
      const first = await bootServer(dbPath);
      await first.manager.create({ id });
      await first.root.get(SqliteService).flush();
      first.root.dispose();
    }

    const second = await bootServer(dbPath);
    try {
      expect(second.manager.sessions.has(id)).toBe(true);
      expect(second.runtimes.scopeOf(id)).toBeUndefined();
      expect(second.mounted).toEqual([]);

      const scopedClient = second.root
        .get(TransportClient)
        .childScope(id);
      const clientScope = second.root.createChild({ id: "client-probe" });
      clientScope.provideAll([
        [TransportClient, scopedClient],
        RpcClientService,
      ]);
      await clientScope.ready();

      await second.root.run(() =>
        second.root.get(RpcClientService).use(SessionRuntimeRpcContract).activate({ id }),
      );

      const rpc = clientScope.run(() => clientScope.get(RpcClientService).use(ProbeContract));
      await expect(rpc.ping()).resolves.toBe(`pong:${id}`);
      expect(second.mounted).toEqual([id]);
      expect(second.runtimes.scopeOf(id)).toBeDefined();

      clientScope.dispose();
    } finally {
      second.root.dispose();
    }
  });

  it("respects acquire() lease and SessionRuntime.useKeepAlive() and evicts idle session runtimes", async () => {
    vi.useFakeTimers();
    const dbPath = createTempDbPath();
    const id = brand<SessionId>("evict-session-1");
    const server = await bootServer(dbPath);

    try {
      const busy = ref(false);
      server.root.run(() => {
        server.runtimes.hooks.setup.use((_, next) => {
          useSetup(() => {
            inject(SessionRuntime).useKeepAlive(busy);
          });
          next();
        });
      });

      await server.manager.create({ id });
      const scope = server.runtimes.scopeOf(id);
      expect(scope).toBeDefined();

      {
        using lease = await server.runtimes.acquire(id);
        expect(lease.scope).toBe(scope);
        vi.advanceTimersByTime(15 * 60_000);
        expect(scope!.isDisposed).toBe(false);
        expect(server.runtimes.scopeOf(id)).toBe(scope);
      }

      busy.value = true;
      vi.advanceTimersByTime(15 * 60_000);
      expect(scope!.isDisposed).toBe(false);

      busy.value = false;
      vi.advanceTimersByTime(11 * 60_000);
      expect(scope!.isDisposed).toBe(true);
      expect(server.runtimes.scopeOf(id)).toBeUndefined();
      expect(server.manager.sessions.has(id)).toBe(true);

      const reactivated = await server.runtimes.activate(id);
      expect(reactivated).not.toBe(scope);
      expect(reactivated.isDisposed).toBe(false);
      expect(server.mounted).toEqual([id, id]);
    } finally {
      server.root.dispose();
    }
  });
});
