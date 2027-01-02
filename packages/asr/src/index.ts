import { onScopeDispose } from "reactivity";

export const ASR_SAMPLE_RATE = 16_000;

export interface AsrTranscribeRequest {
  readonly data: Uint8Array;
  readonly filename?: string;
  readonly mimeType?: string;
  readonly signal?: AbortSignal;
}

export interface AsrTranscribeResult {
  readonly requestId?: string;
  readonly text: string;
  readonly durationMs?: number;
}

export interface AsrStreamEvent {
  readonly type: "partial" | "final" | "error";
  readonly text?: string;
  readonly message?: string;
}

export interface AsrStreamOptions {
  readonly signal?: AbortSignal;
}

export interface AsrStreamSession {
  readonly events: AsyncIterable<AsrStreamEvent>;
  push(pcm16Le: Uint8Array): Promise<void>;
  finish(): Promise<AsrTranscribeResult>;
  cancel(): Promise<void>;
}

export interface AsrProviderInfo {
  readonly id: string;
  readonly label: string;
  readonly supportsStreaming: boolean;
}

// Extensible interface: registers a speech-to-text backend with AsrService.
export interface AsrProvider {
  readonly id: string;
  readonly label: string;
  transcribe(request: AsrTranscribeRequest): Promise<AsrTranscribeResult>;
  createStream?(options?: AsrStreamOptions): AsrStreamSession;
}

export function encodeWav16kMono(
  pcm16Le: Uint8Array,
  sampleRate = ASR_SAMPLE_RATE,
): Uint8Array {
  const dataSize = pcm16Le.byteLength;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, "data");
  view.setUint32(40, dataSize, true);
  const out = new Uint8Array(buffer);
  out.set(pcm16Le, 44);
  return out;
}

function createBufferedStream(
  provider: AsrProvider,
  options?: AsrStreamOptions,
): AsrStreamSession {
  const chunks: Uint8Array[] = [];
  const queue: AsrStreamEvent[] = [];
  let waiter: (() => void) | undefined;
  let closed = false;
  let aborted = false;

  const notify = () => {
    const resolve = waiter;
    waiter = undefined;
    resolve?.();
  };

  const pushEvent = (event: AsrStreamEvent) => {
    queue.push(event);
    notify();
  };

  const onAbort = () => {
    aborted = true;
    closed = true;
    notify();
  };
  options?.signal?.addEventListener("abort", onAbort, { once: true });

  return {
    events: {
      async *[Symbol.asyncIterator]() {
        while (true) {
          while (queue.length > 0) {
            yield queue.shift()!;
          }
          if (closed) return;
          await new Promise<void>((resolve) => {
            waiter = resolve;
          });
        }
      },
    },
    async push(pcm16Le: Uint8Array) {
      if (closed || aborted) return;
      if (pcm16Le.byteLength > 0) {
        chunks.push(pcm16Le.slice());
      }
    },
    async finish(): Promise<AsrTranscribeResult> {
      options?.signal?.removeEventListener("abort", onAbort);
      if (aborted) {
        closed = true;
        notify();
        return { text: "" };
      }
      const totalBytes = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
      if (totalBytes === 0) {
        closed = true;
        pushEvent({ type: "final", text: "" });
        return { text: "" };
      }
      const merged = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      try {
        const wav = encodeWav16kMono(merged, ASR_SAMPLE_RATE);
        const result = await provider.transcribe({
          data: wav,
          filename: "speech.wav",
          mimeType: "audio/wav",
          signal: options?.signal,
        });
        closed = true;
        pushEvent({ type: "final", text: result.text });
        return result;
      } catch (error) {
        closed = true;
        const message = error instanceof Error ? error.message : String(error);
        pushEvent({ type: "error", message });
        throw error;
      }
    },
    async cancel() {
      options?.signal?.removeEventListener("abort", onAbort);
      aborted = true;
      closed = true;
      chunks.length = 0;
      notify();
    },
  };
}

export class AsrService {
  private readonly providers = new Map<string, AsrProvider>();
  private readonly providerOrder: string[] = [];

  useProvider(provider: AsrProvider): () => void {
    const existed = this.providers.has(provider.id);
    this.providers.set(provider.id, provider);
    if (!existed) {
      this.providerOrder.push(provider.id);
    }
    const dispose = () => {
      if (this.providers.get(provider.id) === provider) {
        this.providers.delete(provider.id);
        const idx = this.providerOrder.indexOf(provider.id);
        if (idx >= 0) this.providerOrder.splice(idx, 1);
      }
    };
    onScopeDispose(dispose);
    return dispose;
  }

  listProviders(): readonly AsrProviderInfo[] {
    const list: AsrProviderInfo[] = [];
    for (const id of this.providerOrder) {
      const provider = this.providers.get(id);
      if (!provider) continue;
      list.push({
        id: provider.id,
        label: provider.label,
        supportsStreaming: typeof provider.createStream === "function",
      });
    }
    return list;
  }

  getDefaultProviderId(): string | undefined {
    // Prefer a streaming-capable provider when multiple backends are registered.
    for (const id of this.providerOrder) {
      if (typeof this.providers.get(id)?.createStream === "function") return id;
    }
    return this.providerOrder[0];
  }

  private resolveProvider(providerId?: string): AsrProvider {
    const targetId = providerId ?? this.getDefaultProviderId();
    const provider = targetId ? this.providers.get(targetId) : undefined;
    if (!provider) {
      throw new Error(
        targetId ? `ASR provider "${targetId}" is not registered` : "No ASR provider is configured",
      );
    }
    return provider;
  }

  async transcribe(
    request: AsrTranscribeRequest & { readonly providerId?: string },
  ): Promise<AsrTranscribeResult> {
    const provider = this.resolveProvider(request.providerId);
    return provider.transcribe(request);
  }

  createStream(
    options?: AsrStreamOptions & { readonly providerId?: string },
  ): AsrStreamSession {
    const provider = this.resolveProvider(options?.providerId);
    if (provider.createStream) {
      return provider.createStream(options);
    }
    return createBufferedStream(provider, options);
  }
}
