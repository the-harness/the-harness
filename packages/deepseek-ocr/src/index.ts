import { randomUUID } from "node:crypto";
import { AuthService } from "@harness/auth";
import {
  createScopedRequestSignal,
  DEEPSEEK_DEFAULT_BASE_URL,
  deepseekOrigin,
  type DeepSeekToolsOptions,
} from "@harness/deepseek-core";
import type { DeepSeekFilePurpose } from "@harness/deepseek-files";
import { optionalInject } from "@harness/di";

export type { DeepSeekToolsOptions };

export interface DeepSeekOcrRequest {
  readonly data: Uint8Array;
  readonly filename: string;
  readonly mimeType: string;
  readonly purpose?: Extract<DeepSeekFilePurpose, "text_recognition" | "rich_layout_recognition">;
  readonly signal?: AbortSignal;
}

export interface DeepSeekOcrPage {
  readonly index: number;
  readonly text: string;
  readonly finishReason?: string;
}

export interface DeepSeekOcrResult {
  readonly id: string;
  readonly pageCount: number;
  readonly pages: readonly DeepSeekOcrPage[];
}

export class DeepSeekOcrService {
  readonly options: DeepSeekToolsOptions;

  readonly #requestSignal = createScopedRequestSignal();
  protected readonly auth = optionalInject(AuthService);

  constructor(options: DeepSeekToolsOptions = {}) {
    this.options = options;
  }

  async recognize(request: DeepSeekOcrRequest): Promise<DeepSeekOcrResult> {
    const signal = this.#requestSignal(request.signal);
    signal.throwIfAborted();
    const origin = deepseekOrigin(this.options.baseUrl ?? DEEPSEEK_DEFAULT_BASE_URL);
    const url = `${origin}/v1/tools/ocr`;
    const authResult = await this.auth?.authorize({
      url,
      method: "POST",
      signal,
    });
    signal.throwIfAborted();
    const boundary = `----harness-deepseek-ocr-${randomUUID()}`;
    const purpose = request.purpose ?? "rich_layout_recognition";
    const filename = request.filename.replaceAll('"', "%22");
    const encoder = new TextEncoder();
    const head = encoder.encode(
      [
        `--${boundary}`,
        'Content-Disposition: form-data; name="purpose"',
        "",
        purpose,
        `--${boundary}`,
        `Content-Disposition: form-data; name="file"; filename="${filename}"`,
        `Content-Type: ${request.mimeType}`,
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
      throw new Error(`DeepSeek OCR API failed with HTTP ${response.status}`);
    }
    const text = await response.text();
    signal.throwIfAborted();
    const data = JSON.parse(text.trim()) as Record<string, unknown>;
    const rawPages = Array.isArray(data["pages"]) ? data["pages"] : [];
    const pages: DeepSeekOcrPage[] = rawPages
      .filter((p): p is Record<string, unknown> => typeof p === "object" && p !== null)
      .map((p, idx) => ({
        index: typeof p["index"] === "number" ? p["index"] : idx,
        text: typeof p["text"] === "string" ? p["text"] : "",
        finishReason: typeof p["finish_reason"] === "string" ? p["finish_reason"] : undefined,
      }));
    return {
      id: typeof data["id"] === "string" ? data["id"] : "",
      pageCount: typeof data["page_count"] === "number" ? data["page_count"] : pages.length,
      pages,
    };
  }
}
