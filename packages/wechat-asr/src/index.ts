import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import type {
  AsrProvider,
  AsrStreamEvent,
  AsrStreamOptions,
  AsrStreamSession,
  AsrTranscribeRequest,
  AsrTranscribeResult,
} from "@harness/asr";

export type WechatAsrBackend = "auto" | "mlx" | "cuda" | "openvino" | "cpu";
export type WechatAsrOpenVinoDevice = "CPU" | "GPU" | "NPU";

export interface WechatAsrOptions {
  readonly modelDir?: string;
  readonly binaryPath?: string;
  readonly backend?: WechatAsrBackend;
  readonly ovDevice?: WechatAsrOpenVinoDevice;
  readonly threads?: number;
  readonly blk?: number;
  readonly batch?: number;
}

interface WorkerResponse {
  readonly id: string;
  readonly type: "partial" | "final" | "error";
  readonly text?: string;
  readonly message?: string;
}

interface PendingSession {
  readonly queue: AsrStreamEvent[];
  waiter?: () => void;
  closed: boolean;
  finishResolve?: (result: AsrTranscribeResult) => void;
  finishReject?: (error: Error) => void;
}

function extractWavPcm16Mono16k(data: Uint8Array): Uint8Array {
  if (data.byteLength < 44) return data;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const riff = String.fromCharCode(data[0]!, data[1]!, data[2]!, data[3]!);
  const wave = String.fromCharCode(data[8]!, data[9]!, data[10]!, data[11]!);
  if (riff !== "RIFF" || wave !== "WAVE") return data;

  let offset = 12;
  while (offset + 8 <= data.byteLength) {
    const chunkId = String.fromCharCode(
      data[offset]!,
      data[offset + 1]!,
      data[offset + 2]!,
      data[offset + 3]!,
    );
    const chunkSize = view.getUint32(offset + 4, true);
    if (chunkId === "fmt " && offset + 24 <= data.byteLength) {
      const format = view.getUint16(offset + 8, true);
      const channels = view.getUint16(offset + 10, true);
      const sampleRate = view.getUint32(offset + 12, true);
      const bitsPerSample = view.getUint16(offset + 22, true);
      if (format !== 1 || channels !== 1 || sampleRate !== 16_000 || bitsPerSample !== 16) {
        throw new Error("WeChat ASR requires 16 kHz mono 16-bit PCM WAV");
      }
    } else if (chunkId === "data") {
      const start = offset + 8;
      const end = Math.min(data.byteLength, start + chunkSize);
      return data.subarray(start, end);
    }
    offset += 8 + chunkSize + (chunkSize & 1);
  }
  return data;
}

export class WechatAsrProvider implements AsrProvider {
  readonly id = "wechat-asr";
  readonly label = "WeChat ASR (Local)";

  private readonly options: WechatAsrOptions;
  private readonly sessions = new Map<string, PendingSession>();
  private child: ChildProcessWithoutNullStreams | undefined;
  private stdoutBuffer = "";
  private disposed = false;

  constructor(options: WechatAsrOptions = {}) {
    this.options = options;
  }

  private resolveArgs(): { binaryPath: string; args: string[] } {
    const modelDir = this.options.modelDir ?? process.env.HARNESS_WECHAT_ASR_MODEL_DIR;
    if (!modelDir) {
      throw new Error("WeChat ASR modelDir is not configured (HARNESS_WECHAT_ASR_MODEL_DIR)");
    }
    const binaryPath = this.options.binaryPath ?? process.env.HARNESS_WECHAT_ASR_BIN ?? "wasr";
    const backend =
      this.options.backend ??
      (process.env.HARNESS_WECHAT_ASR_BACKEND as WechatAsrBackend | undefined) ??
      "auto";
    const ovDevice =
      this.options.ovDevice ??
      (process.env.HARNESS_WECHAT_ASR_OV_DEVICE as WechatAsrOpenVinoDevice | undefined);

    const args = [modelDir, "serve"];
    if (backend === "mlx") args.push("--mlx");
    else if (backend === "cuda") args.push("--gpu");
    else if (backend === "openvino") args.push("--openvino");
    else if (backend === "cpu") args.push("--cpu");

    if (ovDevice && backend === "openvino") {
      args.push("--ov-device", ovDevice);
    }
    if (this.options.threads !== undefined) {
      args.push("--threads", String(this.options.threads));
    }
    args.push("--blk", String(this.options.blk ?? 400));
    if (this.options.batch !== undefined) {
      args.push("--batch", String(this.options.batch));
    }
    return { binaryPath, args };
  }

  private ensureWorker(): ChildProcessWithoutNullStreams {
    if (this.disposed) {
      throw new Error("WechatAsrProvider is disposed");
    }
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      return this.child;
    }
    const { binaryPath, args } = this.resolveArgs();
    const child = spawn(binaryPath, args, {
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    this.stdoutBuffer = "";

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      this.stdoutBuffer += chunk;
      let idx = this.stdoutBuffer.indexOf("\n");
      while (idx >= 0) {
        const line = this.stdoutBuffer.slice(0, idx).trim();
        this.stdoutBuffer = this.stdoutBuffer.slice(idx + 1);
        if (line.length > 0) this.handleLine(line);
        idx = this.stdoutBuffer.indexOf("\n");
      }
    });

    const failAll = (message: string) => {
      if (this.child === child) {
        this.child = undefined;
      }
      const err = new Error(message);
      for (const [id, session] of this.sessions) {
        this.sessions.delete(id);
        session.queue.push({ type: "error", message });
        session.closed = true;
        session.waiter?.();
        session.waiter = undefined;
        session.finishReject?.(err);
      }
    };

    child.on("error", (error) => {
      failAll(`Failed to start ${binaryPath}: ${error.message}`);
    });
    child.on("exit", (code, signal) => {
      failAll(`wasr serve exited (${signal ?? code ?? "unknown"})`);
    });

    return child;
  }

  private handleLine(line: string): void {
    let msg: WorkerResponse;
    try {
      msg = JSON.parse(line) as WorkerResponse;
    } catch {
      return;
    }
    const session = this.sessions.get(msg.id);
    if (!session) return;

    if (msg.type === "partial") {
      session.queue.push({ type: "partial", text: msg.text ?? "" });
      session.waiter?.();
      session.waiter = undefined;
      return;
    }
    if (msg.type === "final") {
      const text = msg.text ?? "";
      session.queue.push({ type: "final", text });
      session.closed = true;
      session.waiter?.();
      session.waiter = undefined;
      this.sessions.delete(msg.id);
      session.finishResolve?.({ requestId: msg.id, text });
      return;
    }
    if (msg.type === "error") {
      const message = msg.message ?? "WeChat ASR error";
      session.queue.push({ type: "error", message });
      session.closed = true;
      session.waiter?.();
      session.waiter = undefined;
      this.sessions.delete(msg.id);
      session.finishReject?.(new Error(message));
    }
  }

  private sendCommand(payload: Record<string, unknown>): void {
    const child = this.ensureWorker();
    child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  createStream(options?: AsrStreamOptions): AsrStreamSession {
    const id = randomUUID();
    const state: PendingSession = {
      queue: [],
      closed: false,
    };
    this.sessions.set(id, state);

    const onAbort = () => {
      void cancel();
    };
    options?.signal?.addEventListener("abort", onAbort, { once: true });

    const cancel = async () => {
      options?.signal?.removeEventListener("abort", onAbort);
      if (!this.sessions.has(id)) return;
      this.sessions.delete(id);
      state.closed = true;
      state.waiter?.();
      state.waiter = undefined;
      if (this.child && !this.child.killed && this.child.exitCode === null) {
        try {
          this.sendCommand({ op: "cancel", id });
        } catch {
          // ignore write error during cancel
        }
      }
      state.finishResolve?.({ requestId: id, text: "" });
    };

    try {
      this.sendCommand({ op: "start", id });
    } catch (error) {
      this.sessions.delete(id);
      options?.signal?.removeEventListener("abort", onAbort);
      throw error;
    }

    return {
      events: {
        async *[Symbol.asyncIterator]() {
          while (true) {
            while (state.queue.length > 0) {
              yield state.queue.shift()!;
            }
            if (state.closed) return;
            await new Promise<void>((resolve) => {
              state.waiter = resolve;
            });
          }
        },
      },
      push: async (pcm16Le: Uint8Array) => {
        if (state.closed) return;
        const pcm_b64 = Buffer.from(
          pcm16Le.buffer,
          pcm16Le.byteOffset,
          pcm16Le.byteLength,
        ).toString("base64");
        this.sendCommand({ op: "push", id, pcm_b64 });
      },
      finish: async () => {
        options?.signal?.removeEventListener("abort", onAbort);
        if (state.closed) return { requestId: id, text: "" };
        return new Promise<AsrTranscribeResult>((resolve, reject) => {
          state.finishResolve = resolve;
          state.finishReject = reject;
          try {
            this.sendCommand({ op: "finish", id });
          } catch (error) {
            this.sessions.delete(id);
            state.closed = true;
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        });
      },
      cancel,
    };
  }

  async transcribe(request: AsrTranscribeRequest): Promise<AsrTranscribeResult> {
    const pcm = extractWavPcm16Mono16k(request.data);
    const stream = this.createStream({ signal: request.signal });
    await stream.push(pcm);
    return stream.finish();
  }

  dispose(): void {
    this.disposed = true;
    const child = this.child;
    this.child = undefined;
    for (const [id, session] of this.sessions) {
      this.sessions.delete(id);
      session.closed = true;
      session.waiter?.();
      session.waiter = undefined;
      session.finishReject?.(new Error("WechatAsrProvider disposed"));
    }
    if (child && !child.killed && child.exitCode === null) {
      child.stdin.end();
      child.kill();
    }
  }
}
