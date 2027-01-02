import { randomUUID } from "node:crypto";
import type { AsrProvider, AsrTranscribeRequest, AsrTranscribeResult } from "@harness/asr";
import { AuthService } from "@harness/auth";
import {
  createScopedRequestSignal,
  DEEPSEEK_DEFAULT_BASE_URL,
  deepseekOrigin,
  type DeepSeekToolsOptions,
} from "@harness/deepseek-core";
import { optionalInject } from "@harness/di";

export type { DeepSeekToolsOptions };

export interface DeepSeekAsrRequest {
  readonly data: Uint8Array;
  readonly filename?: string;
  readonly mimeType?: string;
  readonly signal?: AbortSignal;
}

export interface DeepSeekAsrResult {
  readonly requestId?: string;
  readonly text: string;
  readonly durationMs?: number;
}

export class DeepSeekAsrService {

  private readonly requestSignal = createScopedRequestSignal();
  protected readonly auth = optionalInject(AuthService);

  constructor(readonly options: DeepSeekToolsOptions = {}) {
  }

  async transcribe(request: DeepSeekAsrRequest): Promise<DeepSeekAsrResult> {
    const signal = this.requestSignal(request.signal);
    signal.throwIfAborted();
    const origin = deepseekOrigin(this.options.baseUrl ?? DEEPSEEK_DEFAULT_BASE_URL);
    const url = `${origin}/v1/tools/asr`;
    const authResult = await this.auth?.authorize({
      url,
      method: "POST",
      signal,
    });
    signal.throwIfAborted();
    const boundary = `----harness-deepseek-asr-${randomUUID()}`;
    const filename = (request.filename ?? "audio.wav").replaceAll('"', "%22");
    const mimeType = request.mimeType ?? "audio/wav";
    const encoder = new TextEncoder();
    const head = encoder.encode(
      [
        `--${boundary}`,
        `Content-Disposition: form-data; name="file"; filename="${filename}"`,
        `Content-Type: ${mimeType}`,
        "",
        "",
      ].join("\r\n"),
    );
    const tail = encoder.encode(`\r\n--${boundary}--\r\n`);
    const body = new Uint8Array(head.byteLength + request.data.byteLength + tail.byteLength);
    body.set(head);
    body.set(request.data, head.byteLength);
    body.set(tail, head.byteLength + request.data.byteLength);

    const fetchFn = this.options.fetch ?? globalThis.fetch;
    const response = await fetchFn(url, {
      method: "POST",
      redirect: "error",
      headers: {
        ...authResult?.headers,
        "content-type": `multipart/form-data; boundary=${boundary}`,
        accept: "application/json",
      },
      body,
      signal,
    });
    signal.throwIfAborted();
    if (!response.ok) {
      throw new Error(`DeepSeek ASR API failed with HTTP ${response.status}`);
    }
    const data = (await response.json()) as Record<string, unknown>;
    signal.throwIfAborted();
    return {
      requestId: typeof data["request_id"] === "string" ? data["request_id"] : undefined,
      text: typeof data["text"] === "string" ? data["text"] : "",
      durationMs: typeof data["duration_ms"] === "number" ? data["duration_ms"] : undefined,
    };
  }
}

export class DeepSeekAsrProvider implements AsrProvider {
  readonly id: string;
  readonly label = "DeepSeek ASR";
  private readonly service: DeepSeekAsrService;

  constructor(service: DeepSeekAsrService, id = "deepseek-asr") {
    this.service = service;
    this.id = id;
  }

  transcribe(request: AsrTranscribeRequest): Promise<AsrTranscribeResult> {
    return this.service.transcribe(request);
  }
}
