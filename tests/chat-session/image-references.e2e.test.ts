import { brand } from "@harness/brand";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import type { ToolCallId } from "../../packages/llm/src/index.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("persists conversation and tool images once and hydrates request copies after reopen", async () => {
  const harness = await createHarnessModules();
  const artifacts = join(process.cwd(), "temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const directory = mkdtempSync(join(artifacts, "image-references-"));
  const names = ["di", "llm", "context", "sqlite", "linked-tree", "image-storage", "chat-control", "chat-queue", "session-digest", "agent-loop", "model-selection", "model-provider", "agent-preset", "tool-call"];
  try {
    const modules = Object.fromEntries(await Promise.all(names.map(async (name) => [name, await harness.load<any>(`/packages/${name}/src/index.ts`)])));
    const { di, llm, context, sqlite, "linked-tree": trees, "image-storage": images, "chat-control": control, "chat-queue": queues, "session-digest": digest, "agent-loop": agent, "model-selection": selection } = modules;
    const setups = await harness.load<any>("/packages/image-storage/src/setups.ts");
    const toolSetups = await harness.load<any>("/packages/tool-call/src/setups.ts");
    const bytes = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const image = () => llm.ImageBlock.create({ mimeType: "image/png", data: bytes, filename: "pixel.png" });
    const requests: any[] = [];
    class RequestModel extends selection.ModelSelectionService {
      constructor() {
        return Object.create(new.target.prototype);
      }
      stream(request: any) {
        requests.push(request.messages);
        const response = { message: llm.AssistantMessage.create({ provider: "test", model: "test", content: [llm.TextBlock.create({ text: "ok" })] }) };
        return {
          async *[Symbol.asyncIterator]() { yield llm.StreamFinishChunk.create({ response }); },
          result: async () => response,
        };
      }
    }
    const open = () => {
      const root = di.Scope.createRoot();
      root.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: join(directory, "context.db") }),
        di.createDescriptor(images.ImageStorageService, join(directory, "images")),
        trees.LinkedTree,
        modules["agent-preset"].AgentPresetRegistry,
        [selection.ModelSelectionService, RequestModel],
        digest.SessionDigestStore,
      ]);
      const session = root.createChild({ id: "images" });
      session.provideAll([modules["tool-call"].ToolCallService, context.Context, queues.ChatQueueService, di.createDescriptor(digest.SessionDigestService, { id: "images" }), control.ChatControlService, agent.AgentLoop]);
      return { root, session };
    };
    const writer = open();
    const database = writer.root.get(sqlite.SqliteService);
    let reference: string;
    let normalized: string;
    try {
      await writer.session.ready();
      const queue = writer.session.get(queues.ChatQueueService);
      const active = writer.session.get(context.Context);
      await queue.push({ target: "pending", messages: [llm.UserMessage.create({ content: [image()] })] });
      const queued = active.pending[0];
      await queue.push({ target: "pending", messages: [queued] });
      expect(active.pending).toHaveLength(1);
      const stored = active.pending[0].content[0];
      reference = stored.fileId;
      expect(reference).toMatch(/^[a-f0-9]{64}\.(png|jpg|webp)$/);
      expect(stored.data).toBeUndefined();
      const storage = writer.root.get(images.ImageStorageService);
      normalized = (await storage.readBase64(reference)).data;
      writer.session.setup(() => {
        toolSetups.useToolCallExecuteHook();
        writer.session.get(modules["tool-call"].ToolCallService).hooks.execute.use(async () =>
          llm.ToolResultMessage.create({ toolCallId: brand<ToolCallId>("call"), toolName: "camera", content: [image()] }));
      });
      await writer.session.get(agent.AgentLoop).hooks.handleOutput.run({
        response: { message: llm.AssistantMessage.create({ provider: "test", model: "test", content: [llm.ToolCallBlock.create({ id: brand<ToolCallId>("call"), name: "camera", arguments: "{}" })] }) },
        signal: AbortSignal.any([]),
      }, async () => {});
      expect(active.pending[1].content[0].fileId).toBe(reference);
      expect(active.pending[1].content[0].data).toBeUndefined();
      active.commit();
      expect(readdirSync(join(directory, "images", reference.slice(0, 2)))).toEqual([reference]);
      await database.flush();
      const rows = await database.read("SELECT value FROM tree_nodes");
      expect(JSON.stringify(rows)).not.toContain(bytes);
    } finally {
      writer.root.dispose();
      await database.close();
    }
    const reader = open();
    const readerDatabase = reader.root.get(sqlite.SqliteService);
    try {
      await reader.session.ready();
      reader.session.setup(() => setups.useImageStorageRequestHook());
      const active = reader.session.get(context.Context);
      const loop = reader.session.get(agent.AgentLoop);
      active.pending.push(llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Review images" })] }));
      await loop.run();
      const sentImages = requests[0].flatMap((message: any) => message.content ?? []).filter((block: any) => block instanceof llm.ImageBlock);
      expect(sentImages).toHaveLength(2);
      expect(sentImages.every((block: any) => block.data === normalized!)).toBe(true);
      const historical = (await Array.fromAsync(active.readBackward())).map((entry: any) => entry.message).flatMap((message: any) => message.content ?? []);
      expect(historical.filter((block: any) => block instanceof llm.ImageBlock).every((block: any) => block.data === undefined)).toBe(true);
      const storage = reader.root.get(images.ImageStorageService);
      unlinkSync(storage.filePath(reference!)!);
      // A fresh storage instance also excludes an in-memory cache hit.
      const missing = reader.root.createInstance(di.createDescriptor(images.ImageStorageService, join(directory, "images")));
      const original = (await Array.fromAsync(active.readBackward())).map((entry: any) => entry.message).find((message: any) => message.content?.some((block: any) => block instanceof llm.ImageBlock));
      const degraded = await missing.hydrateMessage(original);
      expect(llm.extractText(degraded.content)).toContain("Image unavailable");
      expect(original.content[0].fileId).toBe(reference!);
      expect(original.content[0]).toBeInstanceOf(llm.ImageBlock);
    } finally {
      reader.root.dispose();
      await readerDatabase.close();
    }
  } finally {
    await harness.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
