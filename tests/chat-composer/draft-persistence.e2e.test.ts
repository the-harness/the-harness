import { expect, it, vi } from "vite-plus/test";
import { createOwnerMeta } from "../helpers/access.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("persists and restores composer draft ContentBlock variants across RPC and session_storage", async () => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {
    const [
      di,
      web,
      managerMod,
      transportMod,
      rpcMod,
      llmMod,
      composerContractMod,
      sqliteMod,
      ownerMeta,
    ] = await Promise.all([
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>("/packages/session-manager/src/index.ts"),
      modules.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
      modules.load<typeof import("../../packages/rpc/src/index.ts")>("/packages/rpc/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/chat-composer/src/contract.ts")>("/packages/chat-composer/src/contract.ts"),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
      createOwnerMeta(modules),
    ]);

    const runtime = web.createServerScope();
    await runtime.ready();
    try {
      const manager = runtime.get(managerMod.SessionManager);
      const serverTransport = runtime.get(transportMod.ServerTransport) as InstanceType<
        typeof transportMod.RootServerTransport
      >;
      const sqlite = runtime.get(sqliteMod.SqliteService);

      const sessionId = await manager.create({ draft: true });
      await runtime.ready();

      class InMemoryTransportClient extends transportMod.TransportClient {
        override call(
          route: string,
          options: import("../../packages/transport/src/index.ts").TransportCallOptions = {},
        ) {
          return transportMod.dispatchServerCall(serverTransport, route, {
            ...options,
            meta: options.meta ?? ownerMeta,
          });
        }
        override stream(
          route: string,
          options: import("../../packages/transport/src/index.ts").TransportCallOptions = {},
        ) {
          return transportMod.dispatchServerStream(serverTransport, route, {
            ...options,
            meta: options.meta ?? ownerMeta,
          });
        }
      }

      const clientScope = di.Scope.createRoot();
      clientScope.provide(transportMod.TransportClient, new InMemoryTransportClient().childScope(sessionId));
      clientScope.provide(rpcMod.RpcClientService);
      await clientScope.ready();
      try {
        const draftRpc = clientScope.run(() =>
          clientScope.get(rpcMod.RpcClientService).use(composerContractMod.ComposerDraftRpcContract),
        );

        const textBlock = llmMod.TextBlock.create({ text: "persisted composer draft" });
        await draftRpc.set({ blocks: [textBlock] });
        await sqlite.flush();

        const rows = await sqlite.read<{ session_id: string; key: string; value: string }>(
          "SELECT session_id, key, value FROM session_storage WHERE session_id = ?",
          sessionId,
        );
        expect(rows).toHaveLength(1);
        expect(JSON.parse(rows[0]!.value)).toEqual([
          { $variants: ["core:llm:text"], text: "persisted composer draft" },
        ]);

        const restored = await draftRpc.get();
        expect(restored).toHaveLength(1);
        expect(restored[0]).toBeInstanceOf(llmMod.TextBlock);
        expect((restored[0] as InstanceType<typeof llmMod.TextBlock>).text).toBe(
          "persisted composer draft",
        );

        // Clearing with an empty array deletes the stored row.
        await draftRpc.set({ blocks: [] });
        await sqlite.flush();
        const afterClear = await sqlite.read(
          "SELECT session_id FROM session_storage WHERE session_id = ?",
          sessionId,
        );
        expect(afterClear).toHaveLength(0);
        expect(await draftRpc.get()).toEqual([]);
      } finally {
        clientScope.dispose();
      }
    } finally {
      runtime.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
}, 20_000);
