import { ChatControlStateSyncContract } from "@harness/chat-control/contract";
import { UiChatControlService } from "@harness/chat-control/ui";
import { ChatTranscriptEvent, ChatTranscriptUpdate } from "@harness/chat-transcript/types";
import { Scope } from "@harness/di";
import { AssistantMessage, TextBlock, UserMessage, type Message } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService, type StateSyncClient, type StateSyncContract, type StateSyncEndpoints } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient, type TransportCallOptions } from "@harness/transport";
import { UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { ExtensibleVariants } from "@harness/variants";
import { computed, shallowRef } from "vue";

const runId = shallowRef<string | null>("first");
const notice = shallowRef("");
const saved = UserMessage.create({
  id: "saved-history", content: [TextBlock.create({ text: "Saved history" })],
});
const wakeups = new Set<() => void>();
let started = 0;
let active = 0;
let aborted = 0;

function notifyStreams(): void {
  const pending = [...wakeups];
  wakeups.clear();
  for (const wake of pending) wake();
}

function reply(id: string): Message {
  return AssistantMessage.create({
    id: `${id}-reply`, provider: "fixture", model: "fixture", content: [TextBlock.create({ text: `${id} reply` })],
  });
}

class ActiveHistoryTransport extends TransportClient {
  override async call(route: string): Promise<string> {
    if (route !== "rpc:chatTranscript.loadMessages") throw new Error(`Unexpected request: ${route}`);
    return JSON.stringify({
      startIndex: 0,
      entries: [{ index: 0, message: ExtensibleVariants.serialize(saved) }],
      nextBefore: null,
      hasMore: false,
    });
  }

  override async *stream(route: string, { signal }: TransportCallOptions = {}): AsyncIterable<string> {
    if (route !== "stream:chatTranscript.subscribe") throw new Error(`Unexpected stream: ${route}`);
    started++;
    active++;
    let committed: readonly Message[] = runId.value === null ? [saved] : [saved, reply(runId.value)];
    const update = () => JSON.stringify(ChatTranscriptEvent.serialize(ChatTranscriptUpdate.create({
      startIndex: 0,
      messages: committed.map((message, index) => ({ index, message })),
    })));
    const cancel = () => { aborted++; notifyStreams(); };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      // The subscription opens with the committed tail, so activation never needs a page read.
      yield update();
      while (!signal?.aborted) {
        await new Promise<void>((resolve) => {
          wakeups.add(resolve);
        });
        if (signal?.aborted) return;
        if (runId.value !== null) committed = [saved, reply(runId.value)];
        yield update();
      }
    } finally {
      signal?.removeEventListener("abort", cancel);
      active--;
    }
  }
}

class ActiveHistoryState extends StateSyncClientService {
  override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (contract.namespace !== ChatControlStateSyncContract.namespace) throw new Error(`Unexpected state: ${contract.namespace}`);
    return { active: computed(() => runId.value !== null), notice } as unknown as StateSyncClient<T>;
  }
}

const scope = Scope.createRoot();
scope.provideAll([
  [TransportClient, ActiveHistoryTransport], RpcClientService, StreamClientService,
  [StateSyncClientService, ActiveHistoryState], UiChatControlService, UiChatTranscriptService,
]);

// Two activations share one subscription: the transcript is a single long-lived stream.
export async function startActiveHistory(): Promise<boolean> {
  await scope.ready();
  const transcript = scope.get(UiChatTranscriptService);
  void transcript.loadHistory();
  void transcript.loadHistory();
  await new Promise((resolve) => setTimeout(resolve, 50));
  return started === 1;
}

export function activeHistoryState() {
  const transcript = scope.get(UiChatTranscriptService);
  return { started, active, aborted, messages: transcript.messages.value.map(({ id }) => id) };
}

export function replaceActiveRun(): void {
  runId.value = "second";
  notifyStreams();
}

export function finishActiveRun(): void {
  runId.value = null;
  notifyStreams();
}

export function disposeActiveHistory(): void {
  scope.dispose();
}
