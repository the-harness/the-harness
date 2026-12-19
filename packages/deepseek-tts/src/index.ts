import { AuthService } from "@harness/auth";
import {
  createScopedRequestSignal,
  DEEPSEEK_DEFAULT_BASE_URL,
  deepseekOrigin,
  type DeepSeekToolsOptions,
} from "@harness/deepseek-core";
import { optionalInject } from "@harness/di";

export type { DeepSeekToolsOptions };

export interface DeepSeekTtsRequest {
  readonly text: string;
  readonly voiceId?: "stella" | "tide" | (string & {});
  readonly format?: "wav" | "pcm";
  readonly filterMarkdown?: boolean;
  readonly signal?: AbortSignal;
}

export class DeepSeekTtsService {
  readonly options: DeepSeekToolsOptions;

  readonly #requestSignal = createScopedRequestSignal();
  protected readonly auth = optionalInject(AuthService);

  constructor(options: DeepSeekToolsOptions = {}) {
    this.options = options;
  }

  async synthesize(request: DeepSeekTtsRequest): Promise<ReadableStream<Uint8Array>> {
    const signal = this.#requestSignal(request.signal);
    signal.throwIfAborted();
    const origin = deepseekOrigin(this.options.baseUrl ?? DEEPSEEK_DEFAULT_BASE_URL);
    const url = `${origin}/v1/tools/tts`;
    const authResult = await this.auth?.authorize({
      url,
      method: "POST",
      signal,
    });
    signal.throwIfAborted();
    const fetchFn = this.options.fetch ?? globalThis.fetch;
    const response = await fetchFn(url, {
      method: "POST",
      redirect: "error",
      headers: {
        ...authResult?.headers,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        text: request.text,
        voice_id: request.voiceId ?? "stella",
        format: request.format ?? "wav",
        filter_markdown: request.filterMarkdown,
      }),
      signal,
    });
    signal.throwIfAborted();
    if (!response.ok || response.body === null) {
      throw new Error(`DeepSeek TTS API failed with HTTP ${response.status}`);
    }
    return response.body;
  }
}
