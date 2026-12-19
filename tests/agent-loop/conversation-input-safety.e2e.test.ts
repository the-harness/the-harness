import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";
import type { Scope } from "../../packages/di/src/index.ts";
import type { MessageId } from "../../packages/llm/src/index.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

const modules = await createHarnessModules();
const [agent, context, di, llm, mock, selection, sqlite, trees, providers, queues, control, presets, digest, images, imageSetups] = await Promise.all([
  modules.load<typeof import("../../packages/agent-loop/src/index.ts")>("/packages/agent-loop/src/index.ts"),
  modules.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts"),
  modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
  modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
  modules.load<typeof import("../../packages/mock-llm/src/index.ts")>("/packages/mock-llm/src/index.ts"),
  modules.load<typeof import("../../packages/model-selection/src/index.ts")>("/packages/model-selection/src/index.ts"),
  modules.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
  modules.load<typeof import("../../packages/linked-tree/src/index.ts")>("/packages/linked-tree/src/index.ts"),
  modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
  modules.load<typeof import("../../packages/chat-queue/src/index.ts")>("/packages/chat-queue/src/index.ts"),
  modules.load<typeof import("../../packages/chat-control/src/index.ts")>("/packages/chat-control/src/index.ts"),
  modules.load<typeof import("../../packages/agent-preset/src/index.ts")>("/packages/agent-preset/src/index.ts"),
  modules.load<typeof import("../../packages/session-digest/src/index.ts")>("/packages/session-digest/src/index.ts"),
  modules.load<typeof import("../../packages/image-storage/src/index.ts")>("/packages/image-storage/src/index.ts"),
  modules.load<typeof import("../../packages/image-storage/src/setups.ts")>("/packages/image-storage/src/setups.ts"),
]);
let directory: string;
beforeAll(() => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  directory = mkdtempSync(join(artifacts, "conversation-input-safety-"));
});
afterAll(async () => {
  await modules.close();
  rmSync(directory, { recursive: true, force: true });
});
const question = (text: string, id?: string) => llm.UserMessage.create({ id: id === undefined ? undefined : brand<MessageId>(id), content: [llm.TextBlock.create({ text })] });
async function open(path = ":memory:") {
  const root = di.Scope.createRoot();
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path }), trees.LinkedTree,
    providers.ModelProviderManager, digest.SessionDigestStore, presets.AgentPresetRegistry,
    di.createDescriptor(images.ImageStorageService, join(directory, "attachments")),
  ]);
  const providerScope = root
    .get(providers.ModelProviderManager)
    .createProviderScope(brand<ModelProviderId>("mock"));
  providerScope.provide(
    providers.ModelProvider,
    di.createDescriptor(mock.ScriptedMockLlmProvider, {
      providerId: brand<ModelProviderId>("mock"),
      models: [{ id: "mock", name: "Mock" }],
    }),
  );
  const provider = providerScope.get(providers.ModelProvider) as InstanceType<typeof mock.ScriptedMockLlmProvider>;
  const session = root.createChild({ id: "conversation" });
  session.provideAll([
    context.Context, selection.ModelSelectionService, agent.AgentLoop,
    di.createDescriptor(digest.SessionDigestService, { id: "conversation" }),
    control.ChatControlService, queues.ChatQueueService,
  ]);
  await session.ready();
  session.get(selection.ModelSelectionService).select(brand<ModelId>("mock"));
  return { root, session, provider, active: session.get(context.Context), loop: session.get(agent.AgentLoop) };
}
async function close(root: Scope) {
  const db = root.get(sqlite.SqliteService);
  root.dispose();
  await db.close();
}

it("returns an admitted input once when a synchronous batch observer aborts before invocation", async () => {
  const { root, session, provider, active, loop } = await open();
  try {
    const input = question("Retry once");
    active.pending.push(input);
    const observer = session.createChild();
    observer.run(() => active.hooks.batch.use((messages, next) => {
      const batch = next(messages);
      loop.abort(llm.AbortedErrorInfo.create({}));
      return batch;
    }));
    await loop.run();
    expect(provider.requests).toHaveLength(0);
    expect(active.length).toBe(0);
    expect(active.pending.filter((message) => message.id === input.id)).toEqual([input]);
    observer.dispose();
    provider.enqueue("Retried");
    await loop.run();
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]!.request.messages.filter((message) => message.id === input.id)).toHaveLength(1);
    expect(active.pending.some((message) => message.id === input.id)).toBe(false);
    expect(active.length).toBe(1);
  } finally { await close(root); }
});

it("persists restored pending metadata edited in place without a structural edit", async () => {
  const path = join(directory, "metadata.db");
  const first = await open(path);
  const input = question("Persist metadata");
  first.active.pending.push(input);
  await close(first.root);
  const second = await open(path);
  try {
    expect(second.active.pending.map((message) => message.id)).toEqual([input.id]);
    second.active.pending[0]!.meta.set(queues.TurnGroupField, "restored-group");
  } finally { await close(second.root); }
  const third = await open(path);
  try {
    expect(third.active.pending).toHaveLength(1);
    expect(third.active.pending[0]!.id).toBe(input.id);
    expect(third.active.pending[0]!.meta.get(queues.TurnGroupField)).toBe("restored-group");
  } finally { await close(third.root); }
});

it("replaces a retried pending input in place and prepares its new attachment for the request", async () => {
  const { root, session, provider, active, loop } = await open();
  try {
    session.setup(() => imageSetups.useImageStorageRequestHook());
    const queue = session.get(queues.ChatQueueService);
    const before = question("Before");
    const original = question("Lost acknowledgement");
    const after = question("After");
    expect(await queue.push({ target: "pending", messages: [before, original, after] })).toBe(true);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
    const stored = await root.get(images.ImageStorageService).save(png, "image/png", "retry.png");
    const retry = llm.UserMessage.create({ id: original.id, content: [
      llm.TextBlock.create({ text: "Retry with attachment" }),
      llm.ImageBlock.create({ fileId: stored.id, mimeType: stored.mimeType }),
    ] });
    expect(await queue.push({ target: "pending", messages: [retry, retry] })).toBe(true);
    expect(active.pending.map((message) => message.id)).toEqual([before.id, original.id, after.id]);
    expect(active.pending[1]).toBe(retry);
    provider.enqueue("Received");
    await loop.run();
    expect(provider.requests).toHaveLength(1);
    const request = provider.requests[0]!.request.messages.find((message) => message.id === original.id) as InstanceType<typeof llm.UserMessage>;
    expect(llm.extractText(request.content)).toBe("Retry with attachment");
    const attachment = request.content.find((block) => block instanceof llm.ImageBlock) as InstanceType<typeof llm.ImageBlock>;
    expect(attachment.data).toBeTruthy();
  } finally { await close(root); }
});
