import { ChatControlStateSyncContract } from "@harness/chat-control/contract";
import { UiChatControlService } from "@harness/chat-control/ui";
import { Scope } from "@harness/di";
import { AssistantMessage, TextBlock, UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService, type StateSyncClient, type StateSyncContract, type StateSyncEndpoints } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient, type TransportCallOptions } from "@harness/transport";
import { UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { ExtensibleVariants } from "@harness/variants";
import { shallowRef } from "vue";

const runId = shallowRef<string | null>("first");
const notice = shallowRef("");
const history = Promise.withResolvers<void>();
const streams = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>();
let calls = 0;
let started = 0;
let active = 0;
let aborted = 0;
let completed = false;

class ActiveHistoryTransport extends TransportClient {
  override async call(route: string): Promise<string> {
    if (route !== "rpc:chatTranscript.loadMessages") throw new Error(`Unexpected request: ${route}`);
    calls++;
    await history.promise;
    return JSON.stringify({
      messages: [ExtensibleVariants.serialize(UserMessage.create({
        id: "saved-history", content: [TextBlock.create({ text: "Saved history" })],
      }))],
      nextBefore: null,
      hasMore: false,
    });
  }

  override async *stream(route: string, { signal }: TransportCallOptions = {}): AsyncIterable<string> {
    if (route !== "stream:chatTranscript.subscribe") throw new Error(`Unexpected stream: ${route}`);
    const id = runId.value!;
    const release = Promise.withResolvers<void>();
    streams.set(id, release);
    const cancel = () => { aborted++; release.resolve(); };
    signal?.addEventListener("abort", cancel, { once: true });
    started++;
    active++;
    try {
      yield JSON.stringify({ type: "message", message: ExtensibleVariants.serialize(AssistantMessage.create({
        id: `${id}-reply`, provider: "fixture", model: "fixture", content: [TextBlock.create({ text: `${id} reply` })],
      })) });
      await release.promise;
    } finally {
      active--;
      signal?.removeEventListener("abort", cancel);
    }
  }
}

class ActiveHistoryState extends StateSyncClientService {
  override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (contract.namespace !== ChatControlStateSyncContract.namespace) throw new Error(`Unexpected state: ${contract.namespace}`);
    return { runId, notice } as unknown as StateSyncClient<T>;
  }
}

const scope = Scope.createRoot();
scope.provideAll([
  [TransportClient, ActiveHistoryTransport], RpcClientService, StreamClientService,
  [StateSyncClientService, ActiveHistoryState], UiChatControlService, UiChatTranscriptService,
]);

export async function startActiveHistory(): Promise<boolean> {
  await scope.ready();
  const transcript = scope.get(UiChatTranscriptService);
  const request = transcript.loadHistory();
  const shared = request === transcript.loadHistory();
  void request.then(() => { completed = true; });
  return shared;
}

export function releaseActiveHistory(): void {
  history.resolve();
}

export function activeHistoryState() {
  const transcript = scope.get(UiChatTranscriptService);
  return { calls, started, active, aborted, completed, running: transcript.isRunning.value, messages: transcript.messages.value.map(({ id }) => id) };
}

export function replaceActiveRun(): void {
  runId.value = "second";
}

export function finishActiveRun(): void {
  streams.get(runId.value!)!.resolve();
}

export function disposeActiveHistory(): void {
  scope.dispose();
}
