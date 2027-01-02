import { resolve } from "node:path";
import { brand } from "../../packages/brand/src/index.ts";
import { expect, it } from "vite-plus/test";
import type { MessageId } from "../../packages/llm/src/index.ts";
import type { TransportCallOptions } from "../../packages/transport/src/index.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("loads initial and earlier transcript pages through the registered history RPC client", { timeout: 30_000 }, async () => {
  const modules = await createHarnessModules({ aliases: [
    { find: /^reactivity$/, replacement: resolve("apps/web/src/reactivity.ts") },
  ] });
  const [di, transport, rpc, stream, state, control, transcript, types, llm] = await Promise.all([
    modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
    modules.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
    modules.load<typeof import("../../packages/rpc/src/index.ts")>("/packages/rpc/src/index.ts"),
    modules.load<typeof import("../../packages/stream/src/index.ts")>("/packages/stream/src/index.ts"),
    modules.load<typeof import("../../packages/state-sync/src/index.ts")>("/packages/state-sync/src/index.ts"),
    modules.load<typeof import("../../packages/chat-control/src/ui.ts")>("/packages/chat-control/src/ui.ts"),
    modules.load<typeof import("../../packages/chat-transcript/src/ui.ts")>("/packages/chat-transcript/src/ui.ts"),
    modules.load<typeof import("../../packages/chat-transcript/src/types.ts")>("/packages/chat-transcript/src/types.ts"),
    modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
  ]);
  const calls: unknown[] = [];
  class HistoryTransport extends transport.TransportClient {
    async call(route: string, options?: import("../../packages/transport/src/index.ts").TransportCallOptions) {
      if (route !== "rpc:chatTranscript.loadMessages") throw new Error(route);
      const input = JSON.parse(options?.body as string);
      calls.push(input);
      const older = input.before === 1;
      // The latest page starts at the tail; the older page continues at the index before it.
      const index = older ? 0 : 1;
      return JSON.stringify({
        startIndex: index,
        entries: [{
          index,
          message: llm.Message.serialize(llm.UserMessage.create({ id: brand<MessageId>(older ? "old" : "latest"), content: [] })),
        }],
        nextBefore: older ? null : 1,
        hasMore: !older,
      });
    }
    // The committed tail arrives with the subscription; the RPC only serves older pages.
    async *stream(route: string) {
      if (route !== "stream:chatTranscript.subscribe") return;
      yield JSON.stringify(types.ChatTranscriptEvent.serialize(types.ChatTranscriptUpdate.create({
        startIndex: 1,
        messages: [{ index: 1, message: llm.UserMessage.create({ id: brand<MessageId>("latest"), content: [] }) }],
      })));
      await new Promise(() => {});
    }
  }
  const scope = di.Scope.createRoot();
  try {
    scope.provideAll([[transport.TransportClient, HistoryTransport], rpc.RpcClientService, stream.StreamClientService, state.StateSyncClientService, control.UiChatControlService, transcript.UiChatTranscriptService]);
    await scope.ready();
    const client = scope.get(transcript.UiChatTranscriptService);
    await client.loadHistory();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(client.messages.value.map(message => message.id)).toEqual(["latest"]);
    expect(await client.loadOlder()).toBe(1);
    expect(client.messages.value.map(message => message.id)).toEqual(["old", "latest"]);
    expect(calls).toEqual([{ before: 1, limit: 30 }]);
  } finally {
    scope.dispose();
    await modules.close();
  }
});

it("adjusts the history cursor when a truncation cuts below the loaded tail boundary", { timeout: 30_000 }, async () => {
  const modules = await createHarnessModules({ aliases: [
    { find: /^reactivity$/, replacement: resolve("apps/web/src/reactivity.ts") },
  ] });
  const [di, transport, rpc, stream, state, control, transcript, types, llm] = await Promise.all([
    modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
    modules.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
    modules.load<typeof import("../../packages/rpc/src/index.ts")>("/packages/rpc/src/index.ts"),
    modules.load<typeof import("../../packages/stream/src/index.ts")>("/packages/stream/src/index.ts"),
    modules.load<typeof import("../../packages/state-sync/src/index.ts")>("/packages/state-sync/src/index.ts"),
    modules.load<typeof import("../../packages/chat-control/src/ui.ts")>("/packages/chat-control/src/ui.ts"),
    modules.load<typeof import("../../packages/chat-transcript/src/ui.ts")>("/packages/chat-transcript/src/ui.ts"),
    modules.load<typeof import("../../packages/chat-transcript/src/types.ts")>("/packages/chat-transcript/src/types.ts"),
    modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
  ]);
  const calls: unknown[] = [];
  let pushFrame: ((update: InstanceType<typeof types.ChatTranscriptUpdate>) => void) | undefined;
  class TruncatingTransport extends transport.TransportClient {
    async call(route: string, options?: TransportCallOptions) {
      if (route !== "rpc:chatTranscript.loadMessages") throw new Error(route);
      calls.push(JSON.parse(options?.body as string));
      return JSON.stringify({
        startIndex: 10,
        entries: [{
          index: 10,
          message: llm.Message.serialize(llm.UserMessage.create({ id: brand<MessageId>("u10"), content: [] })),
        }],
        nextBefore: 10,
        hasMore: true,
      });
    }
    async *stream(route: string) {
      if (route !== "stream:chatTranscript.subscribe") return;
      const queue: Array<InstanceType<typeof types.ChatTranscriptUpdate>> = [
        types.ChatTranscriptUpdate.create({
          startIndex: 50,
          messages: [{ index: 50, message: llm.UserMessage.create({ id: brand<MessageId>("u50"), content: [] }) }],
        }),
      ];
      let wake: (() => void) | undefined;
      pushFrame = (update) => {
        queue.push(update);
        wake?.();
        wake = undefined;
      };
      while (true) {
        const next = queue.shift();
        if (next) {
          yield JSON.stringify(types.ChatTranscriptEvent.serialize(next));
          continue;
        }
        const deferred = Promise.withResolvers<void>();
        wake = deferred.resolve;
        await deferred.promise;
      }
    }
  }
  const scope = di.Scope.createRoot();
  try {
    scope.provideAll([[transport.TransportClient, TruncatingTransport], rpc.RpcClientService, stream.StreamClientService, state.StateSyncClientService, control.UiChatControlService, transcript.UiChatTranscriptService]);
    await scope.ready();
    const client = scope.get(transcript.UiChatTranscriptService);
    await client.loadHistory();
    await expect.poll(() => client.messages.value.map((message) => message.id)).toEqual(["u50"]);
    expect(client.hasMoreMessages()).toBe(true);

    pushFrame?.(types.ChatTranscriptUpdate.create({ startIndex: 20, messages: [] }));
    await expect.poll(() => client.messages.value).toEqual([]);
    expect(client.hasMoreMessages()).toBe(true);
    expect(await client.loadOlder()).toBe(1);
    expect(calls).toEqual([{ before: 20, limit: 30 }]);
    expect(client.messages.value.map((message) => message.id)).toEqual(["u10"]);

    pushFrame?.(types.ChatTranscriptUpdate.create({ startIndex: 0, messages: [] }));
    await expect.poll(() => client.messages.value).toEqual([]);
    expect(client.hasMoreMessages()).toBe(false);
    expect(await client.loadOlder()).toBe(0);
    expect(calls).toHaveLength(1);
  } finally {
    scope.dispose();
    await modules.close();
  }
});

it("reports hasMore false when the snapshot reports no visible messages before startIndex", { timeout: 30_000 }, async () => {
  const modules = await createHarnessModules({ aliases: [
    { find: /^reactivity$/, replacement: resolve("apps/web/src/reactivity.ts") },
  ] });
  const [di, transport, rpc, stream, state, control, transcript, types, llm] = await Promise.all([
    modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
    modules.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
    modules.load<typeof import("../../packages/rpc/src/index.ts")>("/packages/rpc/src/index.ts"),
    modules.load<typeof import("../../packages/stream/src/index.ts")>("/packages/stream/src/index.ts"),
    modules.load<typeof import("../../packages/state-sync/src/index.ts")>("/packages/state-sync/src/index.ts"),
    modules.load<typeof import("../../packages/chat-control/src/ui.ts")>("/packages/chat-control/src/ui.ts"),
    modules.load<typeof import("../../packages/chat-transcript/src/ui.ts")>("/packages/chat-transcript/src/ui.ts"),
    modules.load<typeof import("../../packages/chat-transcript/src/types.ts")>("/packages/chat-transcript/src/types.ts"),
    modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
  ]);
  class HiddenPrefixTransport extends transport.TransportClient {
    async *stream(route: string) {
      if (route !== "stream:chatTranscript.subscribe") return;
      yield JSON.stringify(types.ChatTranscriptEvent.serialize(types.ChatTranscriptUpdate.create({
        startIndex: 10,
        hasMore: false,
        messages: [{ index: 10, message: llm.UserMessage.create({ id: brand<MessageId>("u10"), content: [] }) }],
      })));
      await new Promise(() => {});
    }
  }
  const scope = di.Scope.createRoot();
  try {
    scope.provideAll([[transport.TransportClient, HiddenPrefixTransport], rpc.RpcClientService, stream.StreamClientService, state.StateSyncClientService, control.UiChatControlService, transcript.UiChatTranscriptService]);
    await scope.ready();
    const client = scope.get(transcript.UiChatTranscriptService);
    await client.loadHistory();
    await expect.poll(() => client.messages.value.map((message) => message.id)).toEqual(["u10"]);
    expect(client.hasMoreMessages()).toBe(false);
  } finally {
    scope.dispose();
    await modules.close();
  }
});
