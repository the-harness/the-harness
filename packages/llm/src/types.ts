// @unocss-include
import { ExtensibleVariants, variant } from "@harness/variants";
import type { AssistantMessage, Message } from "./message.ts";

export abstract class ToolDeclaration extends ExtensibleVariants {
  declare readonly name: string;
  declare readonly description: string;
}

export interface ToolGrammar {
  readonly syntax: string;
  readonly definition: string;
}

@variant("core:llm:tool:function")
export class FunctionToolDeclaration extends ToolDeclaration {
  declare readonly parameters: Record<string, unknown>;
}

@variant("core:llm:tool:freeform")
export class FreeformToolDeclaration extends ToolDeclaration {
  declare readonly grammar?: ToolGrammar;
}

// Extensible: providers can describe additional model capabilities by ID.
export interface LlmModelCapability {
  readonly id: string;
  readonly label: string;
  readonly icon?: string | { readonly src: string; readonly monochrome?: boolean };
}

export abstract class Modality extends ExtensibleVariants {
  declare readonly label?: string;
  declare readonly icon?: LlmModelCapability["icon"];
}

@variant("core:llm:modality:text")
export class TextModality extends Modality {}

@variant("core:llm:modality:image")
export class ImageModality extends Modality {
  override readonly label?: string = "Image input";
  override readonly icon?: LlmModelCapability["icon"] = "i-codicon-device-camera";
  declare readonly maxCountPerRequest?: number;
  declare readonly maxBytesPerItem?: number;
}

@variant("core:llm:modality:video")
export class VideoModality extends Modality {
  override readonly label?: string = "Video input";
  override readonly icon?: LlmModelCapability["icon"] = "i-codicon-device-camera-video";
  declare readonly maxCountPerRequest?: number;
  declare readonly maxBytesPerItem?: number;
  declare readonly maxDurationMs?: number;
}

@variant("core:llm:modality:audio")
export class AudioModality extends Modality {
  override readonly label?: string = "Audio input";
  override readonly icon?: LlmModelCapability["icon"] = "i-codicon-unmute";
  declare readonly maxCountPerRequest?: number;
  declare readonly maxBytesPerItem?: number;
  declare readonly maxDurationMs?: number;
}

@variant("core:llm:modality:pdf")
export class PdfModality extends Modality {
  override readonly label?: string = "PDF input";
  override readonly icon?: LlmModelCapability["icon"] = "i-codicon-file-pdf";
  declare readonly maxCountPerRequest?: number;
  declare readonly maxBytesPerItem?: number;
  declare readonly maxPages?: number;
}

export interface LlmRequest {
  readonly provider: string;
  readonly model: string;
  readonly messages: readonly Message[];
  readonly systemPrompt?: string;
  readonly tools?: readonly ToolDeclaration[];
  readonly reasoning?: boolean | string;
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly sessionId?: string;
  readonly signal?: AbortSignal;
}

export interface WebSearchRequest {
  readonly provider: string;
  readonly query: string;
  readonly signal?: AbortSignal;
}

export interface WebSearchResultItem {
  readonly url: string;
  readonly title: string;
  readonly snippet: string;
}

// Extensible: provider packages implement this interface to serve hosted web search.
export interface WebSearchProvider {
  webSearch(request: WebSearchRequest): Promise<readonly WebSearchResultItem[]>;
}

export interface LlmUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly totalTokens: number;
}

export type LlmStopReason = "stop" | "tool_calls" | "max_tokens" | "aborted" | "error";

export interface LlmErrorOptions extends ErrorOptions {
  readonly retryable?: boolean;
}

export class LlmError extends Error {
  readonly retryable?: boolean;

  constructor(message: string, options?: LlmErrorOptions) {
    super(message, options);
    this.name = new.target.name;
    this.retryable = options?.retryable;
  }
}

export interface LlmResponse {
  readonly message: AssistantMessage;
  readonly stopReason: LlmStopReason;
  readonly usage?: LlmUsage;
  readonly error?: LlmError;
}

export type LlmChunk =
  | { readonly type: "text_delta"; readonly delta: string }
  | { readonly type: "thinking_delta"; readonly delta: string }
  | { readonly type: "tool_call_start"; readonly id: string; readonly name: string }
  | { readonly type: "tool_call_delta"; readonly id: string; readonly delta: string }
  | {
      readonly type: "tool_call_end";
      readonly id: string;
      readonly name: string;
      readonly arguments: string;
    }
  | { readonly type: "finish"; readonly response: LlmResponse };

export interface LlmStream extends AsyncIterable<LlmChunk> {
  result(): Promise<LlmResponse>;
}

export interface LlmModelInfo {
  readonly id: string;
  readonly provider: string;
  readonly name: string;
  readonly reasoning: boolean | readonly string[];
  readonly defaultReasoning?: boolean | string;
  readonly inputModalities: readonly Modality[];
  readonly outputModalities: readonly Modality[];
  readonly contextWindow: number;
  readonly maxTokens: number;
  readonly supportsToolCalls?: boolean;
  readonly capabilities?: readonly LlmModelCapability[];
  /** 该模型 wire 原生接受的 freeform grammar 语法；缺省表示只能收 function 工具。 */
  readonly freeformSyntaxes?: readonly string[];
  readonly systemPromptUpdate?: "in-history" | "leading-only";
  readonly toolUpdate?: "in-history" | "addition-only";
}
