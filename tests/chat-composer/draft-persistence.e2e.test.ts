import { expect, it, vi } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as composerContractMod from "../../packages/chat-composer/src/contract.ts";
import * as di from "../../packages/di/src/index.ts";
import * as llmMod from "../../packages/llm/src/index.ts";
import * as rpcMod from "../../packages/rpc/src/index.ts";
import * as managerMod from "../../packages/session-manager/src/index.ts";
import * as sqliteMod from "../../packages/sqlite/src/index.ts";
import * as transportMod from "../../packages/transport/src/index.ts";
import { ownerMeta } from "../helpers/access.ts";

it("persists and restores composer draft ContentBlock variants across RPC and session_storage", async () => {
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {
    const runtime = web.createServerScope();
    await runtime.ready();
    try {
      const manager = runtime.get(managerMod.SessionManager);
      const serverTransport = runtime.get(transportMod.ServerTransport) as transportMod.RootServerTransport;
      const sqlite = runtime.get(sqliteMod.SqliteService);

      const sessionId = await manager.create({ draft: true });
      await runtime.ready();

      class InMemoryTransportClient extends transportMod.TransportClient {
        override call(route: string, options: transportMod.TransportCallOptions = {}) {
          return transportMod.dispatchServerCall(serverTransport, route, {
            ...options,
            meta: options.meta ?? ownerMeta(),
          });
        }
        override stream(route: string, options: transportMod.TransportCallOptions = {}) {
          return transportMod.dispatchServerStream(serverTransport, route, {
            ...options,
            meta: options.meta ?? ownerMeta(),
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
        expect((restored[0] as llmMod.TextBlock).text).toBe("persisted composer draft");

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
  }
}, 20_000);
