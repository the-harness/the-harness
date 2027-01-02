import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { createOwnerMeta } from "../helpers/access.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import * as modelInputModule from "../../packages/model-input/src/index.ts";

type AccessMod = typeof import("../../packages/access/src/index.ts");
type AccessSetupsMod = typeof import("../../packages/access/src/setups.ts");
type AgentLoopMod = typeof import("../../packages/agent-loop/src/index.ts");
type AgentPresetMod = typeof import("../../packages/agent-preset/src/index.ts");
type BrandMod = typeof import("../../packages/brand/src/index.ts");
type ChatControlMod = typeof import("../../packages/chat-control/src/index.ts");
type ChatQueueMod = typeof import("../../packages/chat-queue/src/index.ts");
type ChatQueueSetupsMod = typeof import("../../packages/chat-queue/src/setups.ts");
type ChatQueueContractMod = typeof import("../../packages/chat-queue/src/contract.ts");
type ImageSrcMod = typeof import("../../packages/chat-transcript/src/imageSrc.ts");
type ContextMod = typeof import("../../packages/context/src/index.ts");
type DiMod = typeof import("../../packages/di/src/index.ts");
type GatewayMod = typeof import("../../packages/gateway/src/index.ts");
type GatewayWebMod = typeof import("../../packages/gateway/src/web.ts");
type ImageProcessorMod = typeof import("../../packages/image-processor/src/index.ts");
type ImageStorageMod = typeof import("../../packages/image-storage/src/index.ts");
type ImageContractMod = typeof import("../../packages/image-storage/src/contract.ts");
type ImageSetupsMod = typeof import("../../packages/image-storage/src/setups.ts");
type LinkedTreeMod = typeof import("../../packages/linked-tree/src/index.ts");
type LlmMod = typeof import("../../packages/llm/src/index.ts");
type ModelProviderMod = typeof import("../../packages/model-provider/src/index.ts");
type ModelSelectionMod = typeof import("../../packages/model-selection/src/index.ts");
type RpcMod = typeof import("../../packages/rpc/src/index.ts");
type SessionDigestMod = typeof import("../../packages/session-digest/src/index.ts");
type SessionForkMod = typeof import("../../packages/session-fork/src/index.ts");
type SessionImagesMod = typeof import("../../packages/session-images/src/index.ts");
type SessionImagesSetupsMod = typeof import("../../packages/session-images/src/setups.ts");
type SessionManagerMod = typeof import("../../packages/session-manager/src/index.ts");
type SessionAccessMod = typeof import("../../packages/session-manager/src/access.ts");
type SessionManagerSetupsMod = typeof import("../../packages/session-manager/src/setups.ts");
type SidechatMod = typeof import("../../packages/sidechat/src/index.ts");
type SqliteMod = typeof import("../../packages/sqlite/src/index.ts");
type StateSyncMod = typeof import("../../packages/state-sync/src/index.ts");
type StreamMod = typeof import("../../packages/stream/src/index.ts");
type SubagentMod = typeof import("../../packages/subagent/src/index.ts");
type TransportDirectMod = typeof import("../../packages/transport-direct/src/index.ts");
type TransportWebClientMod = typeof import("../../packages/transport-web/src/client.ts");
type TransportMod = typeof import("../../packages/transport/src/index.ts");
type UiDiMod = typeof import("../../packages/ui-di/src/index.ts");
type VariantsMod = typeof import("../../packages/variants/src/index.ts");
type WebScopeMod = typeof import("../../apps/web/src/server/scope.ts");
type VueMod = typeof import("vue");

type SessionId = import("../../packages/session-manager/src/types.ts").SessionId;
type Scope = import("../../packages/di/src/index.ts").Scope;
type TransportClient = import("../../packages/transport/src/index.ts").TransportClient;
type TransportCallOptions = import("../../packages/transport/src/index.ts").TransportCallOptions;
type TransportPayload = import("../../packages/transport/src/index.ts").TransportPayload;
type GatewayPeer = import("../../packages/gateway/src/index.ts").GatewayPeer;
type Message = import("../../packages/llm/src/index.ts").Message;
type ImageBlock = import("../../packages/llm/src/index.ts").ImageBlock;
type UserMessage = import("../../packages/llm/src/index.ts").UserMessage;

const viWaitFor = (assertion: () => void) =>
  vi.waitFor(assertion, { timeout: 3_000, interval: 10 });

// Valid 1x1 PNG pixels with distinct colors so their SHA-256 hashes differ.
const PNG_RED = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const PNG_BLUE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg==",
  "base64",
);
const PNG_GREEN = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAEBgIApD5fRAAAAABJRU5ErkJggg==",
  "base64",
);
const PNG_YELLOW = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==",
  "base64",
);
const PNG_CYAN = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNg+P//PwAF/wL+Xg47rQAAAABJRU5ErkJggg==",
  "base64",
);
const PNG_MAGENTA = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z/D/PwAG/gL+DHWJ3gAAAABJRU5ErkJggg==",
  "base64",
);

let modules: HarnessModules;
let access: AccessMod;
let accessSetups: AccessSetupsMod;
let agentLoop: AgentLoopMod;
let agentPreset: AgentPresetMod;
let brandMod: BrandMod;
let chatControl: ChatControlMod;
let chatQueue: ChatQueueMod;
let chatQueueSetups: ChatQueueSetupsMod;
let chatQueueContract: ChatQueueContractMod;
let imageSrcMod: ImageSrcMod;
let contextMod: ContextMod;
let di: DiMod;
let gateway: GatewayMod;
let gatewayWeb: GatewayWebMod;
let imageProcessor: ImageProcessorMod;
let imageStorage: ImageStorageMod;
let imageContract: ImageContractMod;
let imageSetups: ImageSetupsMod;
let linkedTree: LinkedTreeMod;
let llm: LlmMod;
let modelProvider: ModelProviderMod;
let modelSelection: ModelSelectionMod;
let rpcMod: RpcMod;
let sessionDigest: SessionDigestMod;
let sessionFork: SessionForkMod;
let sessionImages: SessionImagesMod;
let sessionImagesSetups: SessionImagesSetupsMod;
let sessionManager: SessionManagerMod;
let sessionAccess: SessionAccessMod;
let sessionManagerSetups: SessionManagerSetupsMod;
let sidechat: SidechatMod;
let sqliteMod: SqliteMod;
let stateSync: StateSyncMod;
let streamMod: StreamMod;
let subagent: SubagentMod;
let transportDirect: TransportDirectMod;
let transportWebClient: TransportWebClientMod;
let transport: TransportMod;
let uiDi: UiDiMod;
let variants: VariantsMod;
let webScope: WebScopeMod;
let vueMod: VueMod;

let TestGuestPrincipal: {
  create(props: {
    readonly guestId: string;
  }): import("../../packages/access/src/index.ts").AccessPrincipal;
};
let ClientTransportAdapter: new (inner: TransportClient) => TransportClient;

function imageClient(scope: Scope) {
  return scope.run(() => scope.get(rpcMod.RpcClientService).use(imageContract.ImageRpcContract));
}

function queueClient(scope: Scope) {
  return scope.run(() =>
    scope.get(rpcMod.RpcClientService).use(chatQueueContract.ChatQueueRpcContract),
  );
}

function makeRpcScope(client: TransportClient, sessionId?: SessionId): Scope {
  const root = di.Scope.createRoot();
  root.provide(transport.TransportClient, di.createDescriptor(ClientTransportAdapter, client));
  root.provide(rpcMod.RpcClientService);
  if (!sessionId) return root;
  const child = root.createChild({ id: `client:${sessionId}` });
  child.provide(
    transport.TransportClient,
    root.get(transport.TransportClient).childScope(sessionId),
  );
  child.provide(rpcMod.RpcClientService);
  return child;
}

describe("PR 4 SessionImageService and session-scoped ImageRpcContract isolation", () => {
  beforeAll(async () => {
    modules = await createHarnessModules({
      aliases: [
        {
          find: /^vue$/,
          replacement: resolve("node_modules/vue/dist/vue.runtime.esm-bundler.js"),
        },
        {
          find: /^reactivity$/,
          replacement: resolve("apps/web/src/reactivity.ts"),
        },
      ],
    });
    [
      access,
      accessSetups,
      agentLoop,
      agentPreset,
      brandMod,
      chatControl,
      chatQueue,
      chatQueueSetups,
      chatQueueContract,
      imageSrcMod,
      contextMod,
      di,
      gateway,
      gatewayWeb,
      imageProcessor,
      imageStorage,
      imageContract,
      imageSetups,
      linkedTree,
      llm,
      modelProvider,
      modelSelection,
      rpcMod,
      sessionDigest,
      sessionFork,
      sessionImages,
      sessionImagesSetups,
      sessionManager,
      sessionAccess,
      sessionManagerSetups,
      sidechat,
      sqliteMod,
      stateSync,
      streamMod,
      subagent,
      transportDirect,
      transportWebClient,
      transport,
      uiDi,
      variants,
      webScope,
      vueMod,
    ] = await Promise.all([
      modules.load<AccessMod>("/packages/access/src/index.ts"),
      modules.load<AccessSetupsMod>("/packages/access/src/setups.ts"),
      modules.load<AgentLoopMod>("/packages/agent-loop/src/index.ts"),
      modules.load<AgentPresetMod>("/packages/agent-preset/src/index.ts"),
      modules.load<BrandMod>("/packages/brand/src/index.ts"),
      modules.load<ChatControlMod>("/packages/chat-control/src/index.ts"),
      modules.load<ChatQueueMod>("/packages/chat-queue/src/index.ts"),
      modules.load<ChatQueueSetupsMod>("/packages/chat-queue/src/setups.ts"),
      modules.load<ChatQueueContractMod>("/packages/chat-queue/src/contract.ts"),
      modules.load<ImageSrcMod>("/packages/chat-transcript/src/imageSrc.ts"),
      modules.load<ContextMod>("/packages/context/src/index.ts"),
      modules.load<DiMod>("/packages/di/src/index.ts"),
      modules.load<GatewayMod>("/packages/gateway/src/index.ts"),
      modules.load<GatewayWebMod>("/packages/gateway/src/web.ts"),
      modules.load<ImageProcessorMod>("/packages/image-processor/src/index.ts"),
      modules.load<ImageStorageMod>("/packages/image-storage/src/index.ts"),
      modules.load<ImageContractMod>("/packages/image-storage/src/contract.ts"),
      modules.load<ImageSetupsMod>("/packages/image-storage/src/setups.ts"),
      modules.load<LinkedTreeMod>("/packages/linked-tree/src/index.ts"),
      modules.load<LlmMod>("/packages/llm/src/index.ts"),
      modules.load<ModelProviderMod>("/packages/model-provider/src/index.ts"),
      modules.load<ModelSelectionMod>("/packages/model-selection/src/index.ts"),
      modules.load<RpcMod>("/packages/rpc/src/index.ts"),
      modules.load<SessionDigestMod>("/packages/session-digest/src/index.ts"),
      modules.load<SessionForkMod>("/packages/session-fork/src/index.ts"),
      modules.load<SessionImagesMod>("/packages/session-images/src/index.ts"),
      modules.load<SessionImagesSetupsMod>("/packages/session-images/src/setups.ts"),
      modules.load<SessionManagerMod>("/packages/session-manager/src/index.ts"),
      modules.load<SessionAccessMod>("/packages/session-manager/src/access.ts"),
      modules.load<SessionManagerSetupsMod>("/packages/session-manager/src/setups.ts"),
      modules.load<SidechatMod>("/packages/sidechat/src/index.ts"),
      modules.load<SqliteMod>("/packages/sqlite/src/index.ts"),
      modules.load<StateSyncMod>("/packages/state-sync/src/index.ts"),
      modules.load<StreamMod>("/packages/stream/src/index.ts"),
      modules.load<SubagentMod>("/packages/subagent/src/index.ts"),
      modules.load<TransportDirectMod>("/packages/transport-direct/src/index.ts"),
      modules.load<TransportWebClientMod>("/packages/transport-web/src/client.ts"),
      modules.load<TransportMod>("/packages/transport/src/index.ts"),
      modules.load<UiDiMod>("/packages/ui-di/src/index.ts"),
      modules.load<VariantsMod>("/packages/variants/src/index.ts"),
      modules.load<WebScopeMod>("/apps/web/src/server/scope.ts"),
      modules.load<VueMod>("/node_modules/vue/dist/vue.runtime.esm-bundler.js"),
    ]);

    @variants.variant("test:session-images:guest-principal")
    class GuestPrincipalImpl extends access.AccessPrincipal.withFields({
      guestId: z.string(),
    }) {

      override equals(
        other: import("../../packages/access/src/index.ts").AccessPrincipal,
      ): boolean {
        return other instanceof GuestPrincipalImpl && this.guestId === other.guestId;
      }
    }
    TestGuestPrincipal = GuestPrincipalImpl;

    class AdapterImpl extends transport.TransportClient {
      private readonly inner: TransportClient;

      constructor(inner: TransportClient) {
        super();
        this.inner = inner;
      }

      override call(
        route: string,
        options?: TransportCallOptions,
      ): Promise<TransportPayload | void> {
        return this.inner.call(route, options);
      }

      override stream(
        route: string,
        options?: TransportCallOptions,
      ): AsyncIterable<string | Uint8Array> {
        return this.inner.stream(route, options);
      }
    }
    ClientTransportAdapter = AdapterImpl;
  });

  afterAll(async () => {
    await modules?.close();
  });

  it("lazily indexes pre-existing Context images, isolates reads across sessions (403 / null), gates upload on SessionPromptCapability, copies on fork/sidechat/subagent, and clears on remove", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "harness-session-images-e2e-"));
    const dbPath = join(tempDir, "harness.db");
    const attachmentsDir = join(tempDir, "attachments");

    const s1 = brandMod.brand<SessionId>("s1-public");
    const s2 = brandMod.brand<SessionId>("s2-private");
    const sDraft = brandMod.brand<SessionId>("s3-draft");

    let imgLegacyS1 = "";
    let imgPrivateS2 = "";

    try {
      // Phase 1: Seed a pre-existing SQLite database BEFORE SessionImageService existed
      // (no `session_images` table yet; committed Context messages contain MediaBlock.fileId).
      {
        const seedScope = di.Scope.createRoot({ id: "seed" });
        seedScope.provideAll([
          di.createDescriptor(sqliteMod.SqliteService, { path: dbPath }),
          imageProcessor.ImageProcessorService,
          di.createDescriptor(imageStorage.ImageStorageService, attachmentsDir),
          linkedTree.LinkedTree,
          sessionManager.SessionManager,
        ]);
        seedScope.setup(() => {
          di.inject(sessionManager.SessionManager).hooks.setup.use(({ id }, next) => {
            di.useSetup(() => {
              const info = di.trackSetupDependency(() =>
                di.inject(sessionManager.SessionManager).sessions.get(id),
              );
              if (!info || info.draft) return;
              di.useServices([contextMod.Context]);
            });
            next();
          });
        });
        await seedScope.ready();

        const storage = seedScope.get(imageStorage.ImageStorageService);
        const savedS1 = await storage.save(PNG_RED, "image/png", "s1-legacy.png");
        const savedS2 = await storage.save(PNG_BLUE, "image/png", "s2-secret.png");
        imgLegacyS1 = savedS1.id;
        imgPrivateS2 = savedS2.id;

        const manager = seedScope.get(sessionManager.SessionManager);
        await manager.create({ id: s1 });
        await manager.create({ id: s2 });

        const ctx1 = manager.sessions.get(s1)!.scope.get(contextMod.Context);
        ctx1.commit([
          llm.UserMessage.create({
            content: [
              llm.TextBlock.create({ text: "Legacy S1 message" }),
              llm.ImageBlock.create({
                fileId: imgLegacyS1,
                mimeType: savedS1.mimeType,
                filename: "s1-legacy.png",
              }),
            ],
          }),
        ]);

        const ctx2 = manager.sessions.get(s2)!.scope.get(contextMod.Context);
        ctx2.commit([
          llm.UserMessage.create({
            content: [
              llm.TextBlock.create({ text: "Private S2 message" }),
              llm.ImageBlock.create({
                fileId: imgPrivateS2,
                mimeType: savedS2.mimeType,
                filename: "s2-secret.png",
              }),
            ],
          }),
        ]);

        const sqlite = seedScope.get(sqliteMod.SqliteService);
        await sqlite.flush();
        seedScope.dispose();
        await sqlite.close();
      }

      // Phase 2: Boot server with AccessPolicyService, SessionImageService, HTTP Gateway, and AgentLoop.
      const capturedLlmRequests: Message[][] = [];
      class CapturingModelSelection extends modelSelection.ModelSelectionService {
        constructor() {
          super();
        }
        override stream(request: { readonly messages: readonly Message[] }) {
          capturedLlmRequests.push([...request.messages]);
          const response = {
            message: llm.AssistantMessage.create({
              provider: "test",
              model: "test",
              content: [llm.TextBlock.create({ text: "acknowledged" })],
            }),
          };
          return {
            async *[Symbol.asyncIterator]() {
              yield llm.StreamFinishChunk.create({ response });
            },
            result: async () => response,
          };
        }
      }

      const openServer = async () => {
        const scope = di.Scope.createRoot({ id: "server" });
        scope.provideAll([
          [transport.ServerTransport, transport.RootServerTransport],
          rpcMod.RpcServerService,
          streamMod.StreamServerService,
          stateSync.StateSyncServerService,
          access.AccessPolicyService,
          di.createDescriptor(sqliteMod.SqliteService, { path: dbPath }),
          imageProcessor.ImageProcessorService,
          di.createDescriptor(imageStorage.ImageStorageService, attachmentsDir),
          linkedTree.LinkedTree,
          agentPreset.AgentPresetRegistry,
          modelProvider.ModelProviderManager,
          [modelSelection.ModelSelectionService, CapturingModelSelection],
          sessionDigest.SessionDigestStore,
          sessionManager.SessionManager,
        ]);
        scope.setup(() => {
          accessSetups.useTransportAccessMiddleware();
          sessionManagerSetups.useSessionTransportSetupHook();
          di.inject(sessionManager.SessionManager).hooks.setup.use(({ id }, next) => {
            di.useServices([
              di.createDescriptor(
                access.AccessScope,
                sessionAccess.SessionAccessResource.create({ sessionId: id }),
              ),
              di.createDescriptor(sessionDigest.SessionDigestService, { id }),
            ]);
            di.useSetup(() => {
              const info = di.trackSetupDependency(() =>
                di.inject(sessionManager.SessionManager).sessions.get(id),
              );
              if (!info || info.draft) return;
              di.useServices([
                contextMod.Context,
                modelInputModule.ModelInput, agentLoop.AgentLoop,
                chatControl.ChatControlService,
                chatQueue.ChatQueueService,
                sessionFork.SessionForkService,
                sidechat.SidechatService,
                subagent.SubagentService,
              ]);
              imageSetups.useImageStorageRequestHook();
              chatQueueSetups.useChatQueueRpcHandlers();
            });
            next();
          });
          imageSetups.useImageHandlers();
          sessionImagesSetups.useSessionImageSetupHook();
          sessionImagesSetups.useSessionImageHandlers();
        });
        await scope.ready();
        return scope;
      };

      const serverScope = await openServer();
      const httpServer = createHttpServer();
      let activeHttpPeer: GatewayPeer | null = null;
      const router = gateway.createGatewayRouter(async () =>
        serverScope.get(transport.ServerTransport),
      );
      gatewayWeb.attachHttpGateway(httpServer, router, {
        authenticators: [
          {
            authenticate() {
              return activeHttpPeer;
            },
          },
        ],
      });
      await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
      const port = (httpServer.address() as AddressInfo).port;

      const ownerAuthority = access.AccessAuthority.full(access.OwnerAccessPrincipal.create());
      const readerS1Authority = access.AccessAuthority.create({
        principal: TestGuestPrincipal.create({ guestId: "reader-s1" }),
        grants: [
          access.AccessGrant.create({
            path: [sessionAccess.SessionAccessResource.create({ sessionId: s1 })],
            capabilities: [sessionAccess.SessionReadCapability.create()],
          }),
        ],
      });
      const prompterS1Authority = access.AccessAuthority.create({
        principal: TestGuestPrincipal.create({ guestId: "prompter-s1" }),
        grants: [
          access.AccessGrant.create({
            path: [sessionAccess.SessionAccessResource.create({ sessionId: s1 })],
            capabilities: [sessionAccess.SessionPromptCapability.create()],
          }),
          access.AccessGrant.create({
            path: [sessionAccess.SessionAccessResource.create({ sessionId: sDraft })],
            capabilities: [sessionAccess.SessionPromptCapability.create()],
          }),
        ],
      });

      activeHttpPeer = { surfaceId: "surf-reader", authority: readerS1Authority };
      vi.stubGlobal("location", { protocol: "http:", host: `127.0.0.1:${port}` });

      try {
        const manager = serverScope.get(sessionManager.SessionManager);
        await manager.create({ id: sDraft, draft: true });

        // Real HTTP/WebSocket transport verification (verifies actual 403 / Forbidden over WebTransportClient).
        const httpReaderRoot = di.Scope.createRoot();
        httpReaderRoot.provideAll([
          transportWebClient.WebTransportConnection,
          [transport.TransportClient, transportWebClient.WebTransportClient],
          rpcMod.RpcClientService,
        ]);
        const httpReaderS1 = httpReaderRoot.createChild({ id: `http:${s1}` });
        httpReaderS1.provide(
          transport.TransportClient,
          httpReaderRoot.get(transport.TransportClient).childScope(s1),
        );
        httpReaderS1.provide(rpcMod.RpcClientService);
        const httpReaderS2 = httpReaderRoot.createChild({ id: `http:${s2}` });
        httpReaderS2.provide(
          transport.TransportClient,
          httpReaderRoot.get(transport.TransportClient).childScope(s2),
        );
        httpReaderS2.provide(rpcMod.RpcClientService);

        try {
          // 1. Reader on S1 can read S1's lazily indexed pre-existing Context image via scope: [S1].
          const readLegacy = await imageClient(httpReaderS1).read({ id: imgLegacyS1 });
          expect(readLegacy).not.toBeNull();
          expect(readLegacy?.mimeType).toBe("image/png");
          expect(readLegacy!.data.byteLength).toBeGreaterThan(0);

          // 2. Reader on S1 gets `null` when probing S2's private image SHA-256 via scope: [S1].
          const probeS2ViaS1 = await imageClient(httpReaderS1).read({ id: imgPrivateS2 });
          expect(probeS2ViaS1).toBeNull();

          // 3. Reader on S1 gets 403 Forbidden reading S2's private image via scope: [S2] or root scope: [].
          await expect(imageClient(httpReaderS2).read({ id: imgPrivateS2 })).rejects.toThrow(
            /403|Forbidden/,
          );
          await expect(imageClient(httpReaderRoot).read({ id: imgLegacyS1 })).rejects.toThrow(
            /403|Forbidden/,
          );

          // 4. Reader on S1 (SessionReadCapability only) is denied (403) uploading on scope: [S1].
          await expect(
            imageClient(httpReaderS1).upload({
              data: new Uint8Array(PNG_GREEN),
              mimeType: "image/png",
              filename: "blocked.png",
            }),
          ).rejects.toThrow(/403|Forbidden/);
        } finally {
          httpReaderRoot.dispose();
        }

        // 5. Collaborator with SessionPromptCapability CAN upload on scope: [S1] AND draft scope: [sDraft].
        const prompterClient = router.clientForPeer({
          surfaceId: "direct-prompter",
          authority: prompterS1Authority,
        });
        const prompterS1Scope = makeRpcScope(prompterClient, s1);
        const prompterDraftScope = makeRpcScope(prompterClient, sDraft);
        const readerClient = router.clientForPeer({
          surfaceId: "direct-reader",
          authority: readerS1Authority,
        });
        const readerS1Scope = makeRpcScope(readerClient, s1);
        const ownerClient = router.clientForPeer({
          surfaceId: "direct-owner",
          authority: ownerAuthority,
        });
        const ownerRootScope = makeRpcScope(ownerClient);

        let uploadedS1Id = "";
        let unsentS1Id = "";
        try {
          const s1Scope = manager.sessions.get(s1)!.scope;
          const s1Context = s1Scope.get(contextMod.Context);
          const s1Input = s1Scope.get(modelInputModule.ModelInput);

          const uploadedS1 = await imageClient(prompterS1Scope).upload({
            data: new Uint8Array(PNG_GREEN),
            mimeType: "image/png",
            filename: "collab.png",
          });
          uploadedS1Id = uploadedS1.id;

          // Reader on S1 can immediately read the collaborator's uploaded image via scope: [S1].
          const readerGotUploaded = await imageClient(readerS1Scope).read({ id: uploadedS1Id });
          expect(readerGotUploaded?.data.byteLength).toBe(uploadedS1.bytes);

          // Collaborator sends and S1 commits a UserMessage (stamped with collaborator messagePrincipalField)
          // referencing `uploadedS1Id` into S1's Context BEFORE forking.
          await queueClient(prompterS1Scope).push({
            target: "pending",
            messages: [
              llm.UserMessage.create({
                content: [
                  llm.TextBlock.create({ text: "Collaborator committed image" }),
                  llm.ImageBlock.create({
                    fileId: uploadedS1Id,
                    mimeType: "image/png",
                    filename: "collab.png",
                  }),
                ],
              }),
            ],
          });
          const committedCollab = s1Context.commit();
          expect(committedCollab).toHaveLength(1);
          expect(
            (committedCollab[0] as UserMessage).content.some(
              (b) => b instanceof llm.ImageBlock && b.fileId === uploadedS1Id,
            ),
          ).toBe(true);

          // Collaborator ALSO uploads an unsent composer image to S1 that is NOT in S1's Context.
          const unsentS1 = await imageClient(prompterS1Scope).upload({
            data: new Uint8Array(PNG_CYAN),
            mimeType: "image/png",
            filename: "unsent-collab.png",
          });
          unsentS1Id = unsentS1.id;
          expect(await imageClient(readerS1Scope).read({ id: unsentS1Id })).not.toBeNull();

          // Draft session upload works in scope: [sDraft] before undraft!
          const uploadedDraft = await imageClient(prompterDraftScope).upload({
            data: new Uint8Array(PNG_YELLOW),
            mimeType: "image/png",
            filename: "draft.png",
          });
          const readBackDraft = await imageClient(prompterDraftScope).read({
            id: uploadedDraft.id,
          });
          expect(readBackDraft?.data.byteLength).toBe(uploadedDraft.bytes);
          expect(await imageClient(readerS1Scope).read({ id: uploadedDraft.id })).toBeNull();

          // Owner can still read/upload via root scope: [] fallback.
          const ownerReadS2 = await imageClient(ownerRootScope).read({ id: imgPrivateS2 });
          expect(ownerReadS2).not.toBeNull();

          // 6. Cross-session forged `fileId` smuggle protection:
          // Collaborator on S1 pushes a UserMessage forging S2's private `fileId` (`imgPrivateS2`).
          await queueClient(prompterS1Scope).push({
            target: "queue",
            messages: [
              llm.UserMessage.create({
                content: [
                  llm.TextBlock.create({ text: "Describe this smuggled image" }),
                  llm.ImageBlock.create({
                    fileId: imgPrivateS2,
                    mimeType: "image/png",
                    filename: "forged.png",
                  }),
                ],
              }),
            ],
          });
          expect(serverScope.getOptional(sessionImages.SessionImageService)).toBeUndefined();
          expect(s1Scope.get(sessionImages.SessionImageService).sessionId).toBe(s1);
          expect(s1Scope.get(sessionImages.SessionImageService).has(imgPrivateS2)).toBe(false);
          expect(await imageClient(prompterS1Scope).read({ id: imgPrivateS2 })).toBeNull();

          // Commit the forged collaborator message into Context before forking to verify
          // neither S1 nor forks ever index `imgPrivateS2`, while ModelInput redacts it on build.
          expect(s1Context.pending).toHaveLength(1);
          const committedForged = s1Context.commit();
          expect(s1Scope.get(sessionImages.SessionImageService).has(imgPrivateS2)).toBe(false);
          const preparedForged = await s1Input.hooks.build.run(
            committedForged,
            async (h) => [...h],
          );
          expect(
            (preparedForged[0] as UserMessage).content.some((b) => b instanceof llm.ImageBlock),
          ).toBe(false);
          expect(llm.extractText((preparedForged[0] as UserMessage).content)).toContain(
            "[Image unavailable: forged.png]",
          );

          // Verify AgentLoop does NOT hydrate S2's private image into S1's LLM request even if passed directly to ModelInput.hooks.build.
          const prepared = await s1Input.hooks.build.run(
            [
              llm.UserMessage.create({
                content: [
                  llm.ImageBlock.create({
                    fileId: imgPrivateS2,
                    mimeType: "image/png",
                    filename: "smuggled.png",
                  }),
                ],
              }),
            ],
            async (h) => [...h],
          );
          expect(
            prepared
              .flatMap((m) => (m instanceof llm.UserMessage ? m.content : []))
              .some((b) => b instanceof llm.ImageBlock),
          ).toBe(false);
          expect(llm.extractText((prepared[0] as UserMessage).content)).toContain(
            "Image unavailable",
          );

          // Legitimate S1 images DO hydrate into base64 for AgentLoop.
          const legitPrepared = await s1Input.hooks.build.run(
            [
              llm.UserMessage.create({
                content: [
                  llm.ImageBlock.create({
                    fileId: imgLegacyS1,
                    mimeType: "image/png",
                    filename: "s1-legacy.png",
                  }),
                  llm.ImageBlock.create({
                    fileId: uploadedS1Id,
                    mimeType: "image/png",
                    filename: "collab.png",
                  }),
                ],
              }),
            ],
            async (h) => [...h],
          );
          const hydratedBlocks = (legitPrepared[0] as UserMessage).content as ImageBlock[];
          expect(hydratedBlocks[0]).toBeInstanceOf(llm.ImageBlock);
          expect(hydratedBlocks[0]!.data).toBeTruthy();
          expect(hydratedBlocks[1]).toBeInstanceOf(llm.ImageBlock);
          expect(hydratedBlocks[1]!.data).toBeTruthy();

          // 7. Fork, Sidechat, and Subagent (`fork: true` vs `fork: false`) Context-derived image ownership.
          const forkId = await s1Scope.get(sessionFork.SessionForkService).fork();
          const sidechatId = await s1Scope.get(sidechat.SidechatService).create();
          const subFork = await s1Scope.get(subagent.SubagentService).create({
            name: "forked-helper",
            fork: true,
          });
          const subClean = await s1Scope.get(subagent.SubagentService).create({
            name: "clean-helper",
            fork: false,
          });

          // Upload a NEW post-fork image to S1 AFTER fork/sidechat creation;
          // fork & sidechat guests must NOT gain access to post-fork images added to S1!
          const postForkSaved = await serverScope
            .get(imageStorage.ImageStorageService)
            .save(PNG_MAGENTA, "image/png", "post-fork-only.png");
          s1Scope.get(sessionImages.SessionImageService).add(postForkSaved.id);

          const forkViewerClient = router.clientForPeer({
            surfaceId: "fork-viewer",
            authority: access.AccessAuthority.create({
              principal: TestGuestPrincipal.create({ guestId: "fork-viewer" }),
              grants: [
                access.AccessGrant.create({
                  path: [sessionAccess.SessionAccessResource.create({ sessionId: forkId })],
                  capabilities: [sessionAccess.SessionReadCapability.create()],
                }),
                access.AccessGrant.create({
                  path: [sessionAccess.SessionAccessResource.create({ sessionId: sidechatId })],
                  capabilities: [sessionAccess.SessionReadCapability.create()],
                }),
                access.AccessGrant.create({
                  path: [sessionAccess.SessionAccessResource.create({ sessionId: subFork.id })],
                  capabilities: [sessionAccess.SessionReadCapability.create()],
                }),
                access.AccessGrant.create({
                  path: [sessionAccess.SessionAccessResource.create({ sessionId: subClean.id })],
                  capabilities: [sessionAccess.SessionReadCapability.create()],
                }),
              ],
            }),
          });
          const forkRpcScope = makeRpcScope(forkViewerClient, forkId);
          const sidechatRpcScope = makeRpcScope(forkViewerClient, sidechatId);
          const subForkRpcScope = makeRpcScope(forkViewerClient, subFork.id);
          const subCleanRpcScope = makeRpcScope(forkViewerClient, subClean.id);

          try {
            // Fork viewer can read committed Context images (`imgLegacyS1` and `uploadedS1Id`) via scope: [forkId],
            // NOT S1's unsent composer image (`unsentS1Id`), S1's post-fork image, or S2's private image!
            expect(await imageClient(forkRpcScope).read({ id: imgLegacyS1 })).not.toBeNull();
            expect(await imageClient(forkRpcScope).read({ id: uploadedS1Id })).not.toBeNull();
            expect(await imageClient(forkRpcScope).read({ id: unsentS1Id })).toBeNull();
            expect(await imageClient(forkRpcScope).read({ id: postForkSaved.id })).toBeNull();
            expect(await imageClient(forkRpcScope).read({ id: imgPrivateS2 })).toBeNull();

            // Fork viewer has NO grant on S1 itself.
            const forkTryS1Scope = makeRpcScope(forkViewerClient, s1);
            try {
              await expect(imageClient(forkTryS1Scope).read({ id: imgLegacyS1 })).rejects.toThrow(
                access.AccessDeniedError,
              );
            } finally {
              forkTryS1Scope.root.dispose();
            }

            // Sidechat viewer can read pre-sidechat committed Context images via scope: [sidechatId], NOT unsent/post-fork/S2.
            expect(await imageClient(sidechatRpcScope).read({ id: imgLegacyS1 })).not.toBeNull();
            expect(await imageClient(sidechatRpcScope).read({ id: uploadedS1Id })).not.toBeNull();
            expect(await imageClient(sidechatRpcScope).read({ id: unsentS1Id })).toBeNull();
            expect(await imageClient(sidechatRpcScope).read({ id: postForkSaved.id })).toBeNull();
            expect(await imageClient(sidechatRpcScope).read({ id: imgPrivateS2 })).toBeNull();

            // Forked subagent owns committed Context images; un-forked subagent (`fork: false`) inherits 0 parent images.
            expect(await imageClient(subForkRpcScope).read({ id: imgLegacyS1 })).not.toBeNull();
            expect(await imageClient(subForkRpcScope).read({ id: uploadedS1Id })).not.toBeNull();
            expect(await imageClient(subForkRpcScope).read({ id: unsentS1Id })).toBeNull();
            expect(await imageClient(subForkRpcScope).read({ id: postForkSaved.id })).toBeNull();
            expect(await imageClient(subForkRpcScope).read({ id: imgPrivateS2 })).toBeNull();
            expect(await imageClient(subCleanRpcScope).read({ id: imgLegacyS1 })).toBeNull();
            expect(await imageClient(subCleanRpcScope).read({ id: uploadedS1Id })).toBeNull();
            expect(await imageClient(subCleanRpcScope).read({ id: unsentS1Id })).toBeNull();
          } finally {
            forkRpcScope.root.dispose();
            sidechatRpcScope.root.dispose();
            subForkRpcScope.root.dispose();
            subCleanRpcScope.root.dispose();
          }

          // 8. Archiving a session disposes its per-session Scope/SessionImageService; unarchiving reloads from SQLite.
          const forkScopeBeforeArchive = manager.sessions.get(forkId)!.scope;
          manager.archive(forkId);
          expect(forkScopeBeforeArchive.isDisposed).toBe(true);
          expect(manager.sessions.get(forkId)).toBeUndefined();
          await manager.unarchive(forkId);
          const unarchivedForkScope = manager.sessions.get(forkId)!.scope;
          await unarchivedForkScope.ready();
          const unarchivedForkImages = unarchivedForkScope.get(sessionImages.SessionImageService);
          expect(unarchivedForkImages.has(imgLegacyS1)).toBe(true);
          expect(unarchivedForkImages.has(uploadedS1Id)).toBe(true);
          expect(unarchivedForkImages.has(unsentS1Id)).toBe(false);
          expect(unarchivedForkImages.has(postForkSaved.id)).toBe(false);
          expect(unarchivedForkImages.has(imgPrivateS2)).toBe(false);

          // Removing a session disposes its per-session Scope and clears its session_images rows without affecting S1.
          const sidechatScopeBeforeRemove = manager.sessions.get(sidechatId)!.scope;
          await manager.remove(sidechatId);
          expect(sidechatScopeBeforeRemove.isDisposed).toBe(true);
          expect(manager.sessions.get(sidechatId)).toBeUndefined();
          expect(s1Scope.get(sessionImages.SessionImageService).has(imgLegacyS1)).toBe(true);
          const sqlite = serverScope.get(sqliteMod.SqliteService);
          await sqlite.flush();
          const sidechatRows = await sqlite.read<{ image_id: string }>(
            "SELECT image_id FROM session_images WHERE session_id = ?",
            sidechatId,
          );
          expect(sidechatRows).toEqual([]);

          // Archive `subFork` and clear its `session_images` rows before restart to exercise cold
          // LinkedTree branch open + async `pendingIndex` indexing on `unarchive()`.
          manager.archive(subFork.id);
          sqlite.write("DELETE FROM session_images WHERE session_id = ?", subFork.id);
          await sqlite.flush();

          // 9. Restart durability: reopen server from SQLite and confirm forkId did NOT absorb S1's unsent or post-fork images.
          router.dispose();
          serverScope.dispose();
          await sqlite.close();

          const reopened = await openServer();
          const reopenedSqlite = reopened.get(sqliteMod.SqliteService);
          try {
            expect(reopened.getOptional(sessionImages.SessionImageService)).toBeUndefined();
            const reopenedManager = reopened.get(sessionManager.SessionManager);
            const reopenedSessions = reopenedManager.sessions;
            await reopenedManager.unarchive(subFork.id);
            const coldSubForkScope = reopenedSessions.get(subFork.id)!.scope;
            await coldSubForkScope.ready();
            const coldSubForkImages = coldSubForkScope.get(sessionImages.SessionImageService);
            expect(coldSubForkImages.has(imgLegacyS1)).toBe(true);
            expect(coldSubForkImages.has(uploadedS1Id)).toBe(true);
            expect(coldSubForkImages.has(unsentS1Id)).toBe(false);
            expect(coldSubForkImages.has(imgPrivateS2)).toBe(false);
            const reopenedS1Images = reopenedSessions
              .get(s1)!
              .scope.get(sessionImages.SessionImageService);
            const reopenedS2Images = reopenedSessions
              .get(s2)!
              .scope.get(sessionImages.SessionImageService);
            const reopenedForkImages = reopenedSessions
              .get(forkId)!
              .scope.get(sessionImages.SessionImageService);
            expect(reopenedS1Images.has(imgLegacyS1)).toBe(true);
            expect(reopenedS1Images.has(uploadedS1Id)).toBe(true);
            expect(reopenedS1Images.has(unsentS1Id)).toBe(true);
            expect(reopenedS1Images.has(postForkSaved.id)).toBe(true);
            expect(reopenedForkImages.has(imgLegacyS1)).toBe(true);
            expect(reopenedForkImages.has(uploadedS1Id)).toBe(true);
            expect(reopenedForkImages.has(unsentS1Id)).toBe(false);
            expect(reopenedForkImages.has(postForkSaved.id)).toBe(false);
            expect(reopenedForkImages.has(imgPrivateS2)).toBe(false);
            expect(reopenedS2Images.has(imgPrivateS2)).toBe(true);
            expect(reopenedS1Images.has(imgPrivateS2)).toBe(false);
          } finally {
            reopened.dispose();
            await reopenedSqlite.close();
          }
        } finally {
          prompterS1Scope.root.dispose();
          prompterDraftScope.root.dispose();
          readerS1Scope.root.dispose();
          ownerRootScope.root.dispose();
        }
      } finally {
        vi.unstubAllGlobals();
        router.dispose();
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
        if (!serverScope.isDisposed) {
          const sqlite = serverScope.get(sqliteMod.SqliteService);
          serverScope.dispose();
          await sqlite.close();
        }
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("resolves ImageRpcContract from the active session child DI Scope in useImageSrc instead of root Scope", async () => {
    const serverScope = di.Scope.createRoot({ id: "ui-scope-test-server" });
    const tempDir = mkdtempSync(join(tmpdir(), "harness-image-src-scope-"));
    try {
      serverScope.provideAll([
        [transport.ServerTransport, transport.RootServerTransport],
        rpcMod.RpcServerService,
        streamMod.StreamServerService,
        stateSync.StateSyncServerService,
        access.AccessPolicyService,
        di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
        imageProcessor.ImageProcessorService,
        di.createDescriptor(imageStorage.ImageStorageService, join(tempDir, "attachments")),
        sessionManager.SessionManager,
      ]);
      serverScope.setup(() => {
        accessSetups.useTransportAccessMiddleware();
        sessionManagerSetups.useSessionTransportSetupHook();
        di.inject(sessionManager.SessionManager).hooks.setup.use(({ id }, next) => {
          di.useServices([
            di.createDescriptor(
              access.AccessScope,
              sessionAccess.SessionAccessResource.create({ sessionId: id }),
            ),
          ]);
          next();
        });
        imageSetups.useImageHandlers();
        sessionImagesSetups.useSessionImageSetupHook();
        sessionImagesSetups.useSessionImageHandlers();
      });
      await serverScope.ready();

      const sessionId = brandMod.brand<SessionId>("ui-session-1");
      await serverScope.get(sessionManager.SessionManager).create({ id: sessionId, draft: true });
      const saved = await serverScope
        .get(imageStorage.ImageStorageService)
        .save(PNG_RED, "image/png", "ui.png");
      serverScope
        .get(sessionManager.SessionManager)
        .sessions.get(sessionId)!
        .scope.get(sessionImages.SessionImageService)
        .add(saved.id);

      const guestMeta = new transport.TransportMeta().set(
        access.transportAuthorityField,
        access.AccessAuthority.create({
          principal: TestGuestPrincipal.create({ guestId: "ui-viewer" }),
          grants: [
            access.AccessGrant.create({
              path: [sessionAccess.SessionAccessResource.create({ sessionId })],
              capabilities: [sessionAccess.SessionReadCapability.create()],
            }),
          ],
        }),
      );

      // Root client has ONLY SessionReadCapability on `sessionId` (so root ImageRpc.read throws Forbidden!).
      const directClient = new transportDirect.DirectTransportClient(
        serverScope.get(transport.ServerTransport),
        guestMeta,
      );
      const uiRoot = di.Scope.createRoot({ id: "ui-root" });
      uiRoot.provide(
        transport.TransportClient,
        di.createDescriptor(ClientTransportAdapter, directClient),
      );
      uiRoot.provide(rpcMod.RpcClientService);

      const uiSessionScope = uiRoot.createChild({ id: `chat:${sessionId}` });
      uiSessionScope.provide(
        transport.TransportClient,
        uiRoot.get(transport.TransportClient).childScope(sessionId),
      );
      uiSessionScope.provide(rpcMod.RpcClientService);

      const renderer = vueMod.createRenderer({
        patchProp() {},
        insert() {},
        remove() {},
        createElement: () => ({}),
        createText: () => ({}),
        createComment: () => ({}),
        setText() {},
        setElementText() {},
        parentNode: () => null,
        nextSibling: () => null,
      });

      await expect(imageClient(uiRoot).read({ id: saved.id })).rejects.toThrow(
        access.AccessDeniedError,
      );

      let readImageSrc!: (image: ImageBlock) => string | undefined;
      const unavailable = new Set<string>();
      const block = llm.ImageBlock.create({
        fileId: saved.id,
        mimeType: "image/png",
        filename: "ui.png",
      });

      const Probe = vueMod.defineComponent({
        setup() {
          readImageSrc = imageSrcMod.useImageSrc(unavailable);
          return () => null;
        },
      });
      const App = vueMod.defineComponent({
        setup() {
          uiDi.provideScope(uiSessionScope);
          return () => vueMod.h(Probe);
        },
      });
      const app = renderer.createApp(App);
      app.mount({});

      try {
        expect(readImageSrc(block)).toBeUndefined();
        await viWaitFor(() => {
          const url = readImageSrc(block);
          expect(url?.startsWith("blob:")).toBe(true);
        });
        expect(unavailable.has(saved.id)).toBe(false);
      } finally {
        app.unmount();
      }

      // Verify clean parent-scope fallback when a child DI Scope does not override RpcClientService.
      let fallbackCalls = 0;
      class StubRpcClientService extends rpcMod.RpcClientService {
        override use() {
          return {
            read: async () => {
              fallbackCalls += 1;
              return { data: new Uint8Array(PNG_RED), mimeType: "image/png" };
            },
          } as never;
        }
      }
      const fallbackRoot = di.Scope.createRoot({ id: "fallback-root" });
      fallbackRoot.provide(rpcMod.RpcClientService, StubRpcClientService);
      const childScope = fallbackRoot.createChild({ id: "fallback-child" });
      let fallbackSrc!: (image: ImageBlock) => string | undefined;
      const FallbackApp = vueMod.defineComponent({
        setup() {
          uiDi.provideScope(childScope);
          return () =>
            vueMod.h(
              vueMod.defineComponent({
                setup() {
                  fallbackSrc = imageSrcMod.useImageSrc();
                  return () => null;
                },
              }),
            );
        },
      });
      const fallbackApp = renderer.createApp(FallbackApp);
      fallbackApp.mount({});
      try {
        fallbackSrc(block);
        await viWaitFor(() => {
          expect(fallbackCalls).toBe(1);
          expect(fallbackSrc(block)?.startsWith("blob:")).toBe(true);
        });
      } finally {
        fallbackApp.unmount();
        fallbackRoot.dispose();
      }

      uiRoot.dispose();
    } finally {
      const sqlite = serverScope.get(sqliteMod.SqliteService);
      serverScope.dispose();
      await sqlite.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("wires SessionImageService and session-scoped ImageRpcContract inside apps/web createServerScope()", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "harness-web-session-images-"));
    const secretKeyPath = join(tempDir, "secret.key");
    writeFileSync(secretKeyPath, Buffer.alloc(32, 7));
    vi.stubEnv("HARNESS_DATA_DIR", tempDir);
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", secretKeyPath);
    try {
      const ownerMeta = await createOwnerMeta(modules);
      const runtime = webScope.createServerScope({ mockLlm: true });
      await runtime.ready();
      const sqlite = runtime.get(sqliteMod.SqliteService);
      const server = runtime.get(transport.ServerTransport);

      try {
        const ownerCalls = serverCalls(server, ownerMeta);
        const s1Id = "web-s1";
        const s2Id = "web-s2";
        await ownerCalls.handleCall("sessions.create", [], { id: s1Id, draft: true });
        await ownerCalls.handleCall("sessions.create", [], { id: s2Id, draft: true });

        const uploaded1 = (await ownerCalls.handleCall(
          "images.upload",
          [s1Id],
          variants.serializeValue({
            data: new Uint8Array(PNG_RED),
            mimeType: "image/png",
            filename: "s1.png",
          }),
        )) as { readonly id: string };
        const uploaded2 = (await ownerCalls.handleCall(
          "images.upload",
          [s2Id],
          variants.serializeValue({
            data: new Uint8Array(PNG_BLUE),
            mimeType: "image/png",
            filename: "s2.png",
          }),
        )) as { readonly id: string };

        const guestS1Meta = new transport.TransportMeta().set(
          access.transportAuthorityField,
          access.AccessAuthority.create({
            principal: access.AnonymousAccessPrincipal.create(),
            grants: [
              access.AccessGrant.create({
                path: [
                  sessionAccess.SessionAccessResource.create({
                    sessionId: brandMod.brand<SessionId>(s1Id),
                  }),
                ],
                capabilities: [sessionAccess.SessionReadCapability.create()],
              }),
            ],
          }),
        );
        const guestCalls = serverCalls(server, guestS1Meta);

        expect(runtime.getOptional(sessionImages.SessionImageService)).toBeUndefined();
        expect(
          runtime
            .get(sessionManager.SessionManager)
            .sessions.get(brandMod.brand<SessionId>(s1Id))!
            .scope.get(sessionImages.SessionImageService)
            .has(uploaded1.id),
        ).toBe(true);
        expect(
          runtime
            .get(sessionManager.SessionManager)
            .sessions.get(brandMod.brand<SessionId>(s1Id))!
            .scope.get(sessionImages.SessionImageService)
            .has(uploaded2.id),
        ).toBe(false);
        expect(
          await guestCalls.handleCall("images.read", [s1Id], { id: uploaded1.id }),
        ).not.toBeNull();
        expect(await guestCalls.handleCall("images.read", [s1Id], { id: uploaded2.id })).toBeNull();
        await expect(
          guestCalls.handleCall("images.read", [s2Id], { id: uploaded2.id }),
        ).rejects.toThrow(/Forbidden/);
        await expect(
          guestCalls.handleCall("images.read", [], { id: uploaded1.id }),
        ).rejects.toThrow(/Forbidden/);
        await expect(
          guestCalls.handleCall(
            "images.upload",
            [s1Id],
            variants.serializeValue({
              data: new Uint8Array(PNG_GREEN),
              mimeType: "image/png",
            }),
          ),
        ).rejects.toThrow(/Forbidden/);
      } finally {
        runtime.dispose();
        await sqlite.close();
      }
    } finally {
      vi.unstubAllEnvs();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
