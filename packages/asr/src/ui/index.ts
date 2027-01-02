import {
  getInlineLogicalLength,
  spliceInlineBlocks,
  UiComposerService,
} from "@harness/chat-composer/ui";
import { inject, onServiceInit } from "@harness/di";
import { TextBlock } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { computed, onScopeDispose, ref, shallowRef, type ComputedRef, type Ref } from "vue";
import { AsrRpcContract, type AsrStreamEventDto } from "../contract.ts";
import { startPcm16Capture, type AudioCaptureHandle } from "./audio.ts";

export type UiAsrStatus = "idle" | "starting" | "recording" | "finishing";

export interface UiAsrState {
  readonly status: UiAsrStatus;
  readonly sessionId?: string;
  readonly providerId?: string;
  readonly supportsStreaming?: boolean;
  readonly error?: string;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

interface ActiveRecording {
  readonly sessionId: string;
  readonly composer: UiComposerService;
  readonly capture: AudioCaptureHandle;
  readonly abortController: AbortController;
  readonly anchorStart: number;
  insertedLength: number;
  lastText: string;
  pushQueue: Promise<void>;
}

export class UiAsrService {
  private readonly rpc = inject(RpcClientService).use(AsrRpcContract);
  private readonly stateRef = shallowRef<UiAsrState>({ status: "idle" });
  private readonly availableRef = ref(false);
  private activeRecording: ActiveRecording | undefined;
  private startingAbortController: AbortController | undefined;

  readonly state: Readonly<Ref<UiAsrState>> = this.stateRef;
  readonly available: ComputedRef<boolean> = computed(() => this.availableRef.value);

  constructor() {
    onServiceInit(() => {
      void this.refreshStatus();
    });
    onScopeDispose(() => {
      void this.cancel();
    });
  }

  async refreshStatus(): Promise<void> {
    try {
      const status = await this.rpc.status();
      this.availableRef.value = status.available;
    } catch {
      this.availableRef.value = false;
    }
  }

  amplitude(): number {
    return this.activeRecording?.capture.amplitude() ?? 0;
  }

  private applyTextToComposer(recording: ActiveRecording, text: string): void {
    if (text === recording.lastText) return;
    recording.lastText = text;
    const start = recording.anchorStart;
    const end = start + recording.insertedLength;
    const replacement = text.length > 0 ? [TextBlock.create({ text })] : [];
    recording.composer.draft.value = spliceInlineBlocks(
      recording.composer.draft.value,
      start,
      end,
      replacement,
    );
    recording.insertedLength = text.length;
    const cursor = start + text.length;
    recording.composer.selection.value = { start: cursor, end: cursor };
  }

  private async consumeEvents(
    recording: ActiveRecording,
    stream: ReadableStream<Uint8Array>,
  ): Promise<void> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newlineIdx = buffer.indexOf("\n");
        while (newlineIdx >= 0) {
          const line = buffer.slice(0, newlineIdx).trim();
          buffer = buffer.slice(newlineIdx + 1);
          if (line.length > 0) {
            this.handleEventLine(recording, line);
          }
          newlineIdx = buffer.indexOf("\n");
        }
      }
      const tail = buffer.trim();
      if (tail.length > 0) {
        this.handleEventLine(recording, tail);
      }
    } catch {
      // Ignore abort / stream close on stop or cancel
    } finally {
      reader.releaseLock();
    }
  }

  private handleEventLine(recording: ActiveRecording, line: string): void {
    let event: AsrStreamEventDto;
    try {
      event = JSON.parse(line) as AsrStreamEventDto;
    } catch {
      return;
    }
    if (event.type === "partial" || event.type === "final") {
      if (typeof event.text === "string") {
        this.applyTextToComposer(recording, event.text);
      }
    } else if (event.type === "error") {
      const message = event.message ?? "Speech recognition failed.";
      this.stateRef.value = { ...this.stateRef.value, error: message };
      recording.composer.notice.value = message;
    }
  }

  async start(composer: UiComposerService): Promise<void> {
    if (this.stateRef.value.status !== "idle") return;
    const abortController = new AbortController();
    this.startingAbortController = abortController;
    this.stateRef.value = { status: "starting" };

    let sessionId: string | undefined;
    let capture: AudioCaptureHandle | undefined;

    try {
      await this.refreshStatus();
      abortController.signal.throwIfAborted();
      if (!this.availableRef.value) {
        this.stateRef.value = { status: "idle", error: "No ASR provider configured." };
        composer.notice.value = "No ASR provider configured.";
        return;
      }

      capture = await startPcm16Capture((pcm16Le) => {
        const recording = this.activeRecording;
        if (!recording) return;
        const pcmBase64 = uint8ToBase64(pcm16Le);
        recording.pushQueue = recording.pushQueue
          .then(() =>
            this.rpc.push(
              { sessionId: recording.sessionId, pcmBase64 },
              recording.abortController.signal,
            ),
          )
          .catch(() => {});
      });
      abortController.signal.throwIfAborted();

      const started = await this.rpc.start({}, abortController.signal);
      sessionId = started.sessionId;
      abortController.signal.throwIfAborted();

      const selection = composer.selection.value;
      const anchorStart =
        selection?.start ?? getInlineLogicalLength(composer.draft.value);
      const anchorEnd = selection?.end ?? anchorStart;
      if (anchorEnd > anchorStart) {
        composer.draft.value = spliceInlineBlocks(
          composer.draft.value,
          anchorStart,
          anchorEnd,
          [],
        );
      }

      const recording: ActiveRecording = {
        sessionId,
        composer,
        capture,
        abortController,
        anchorStart,
        insertedLength: 0,
        lastText: "",
        pushQueue: Promise.resolve(),
      };

      const eventStream = await this.rpc.events({ sessionId }, abortController.signal);
      abortController.signal.throwIfAborted();
      void this.consumeEvents(recording, eventStream);

      this.activeRecording = recording;
      this.stateRef.value = {
        status: "recording",
        sessionId,
        providerId: started.providerId,
        supportsStreaming: started.supportsStreaming,
      };
      composer.notice.value = "";
    } catch (error) {
      abortController.abort();
      if (capture) await capture.stop().catch(() => {});
      if (sessionId) await this.rpc.cancel({ sessionId }).catch(() => {});
      if (this.startingAbortController === abortController) {
        const message =
          error instanceof Error && error.name === "AbortError"
            ? undefined
            : error instanceof Error
              ? error.message
              : String(error);
        this.stateRef.value = { status: "idle", error: message };
        if (message) composer.notice.value = message;
      }
    } finally {
      if (this.startingAbortController === abortController) {
        this.startingAbortController = undefined;
      }
    }
  }

  async stop(): Promise<void> {
    const recording = this.activeRecording;
    if (!recording || this.stateRef.value.status !== "recording") return;
    this.activeRecording = undefined;
    this.stateRef.value = { ...this.stateRef.value, status: "finishing" };

    try {
      const tail = await recording.capture.stop();
      if (tail && tail.byteLength > 0) {
        const pcmBase64 = uint8ToBase64(tail);
        recording.pushQueue = recording.pushQueue
          .then(() => this.rpc.push({ sessionId: recording.sessionId, pcmBase64 }))
          .catch(() => {});
      }
      await recording.pushQueue;
      const result = await this.rpc.finish({ sessionId: recording.sessionId });
      if (result.text.length > 0 || recording.insertedLength > 0) {
        this.applyTextToComposer(recording, result.text);
      }
      recording.composer.requestFocus();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      recording.composer.notice.value = message;
    } finally {
      recording.abortController.abort();
      this.stateRef.value = { status: "idle" };
    }
  }

  async cancel(): Promise<void> {
    if (this.startingAbortController) {
      this.startingAbortController.abort();
      this.startingAbortController = undefined;
    }
    const recording = this.activeRecording;
    if (!recording) {
      this.stateRef.value = { status: "idle" };
      return;
    }
    this.activeRecording = undefined;
    if (recording.insertedLength > 0) {
      this.applyTextToComposer(recording, "");
    }
    recording.abortController.abort();
    await recording.capture.stop().catch(() => {});
    await this.rpc.cancel({ sessionId: recording.sessionId }).catch(() => {});
    this.stateRef.value = { status: "idle" };
  }
}
