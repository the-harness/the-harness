```ts
abstract class LlmErrorInfo extends ExtensibleVariants {
  readonly message: string;
  readonly retry: LlmErrorRetryOptions | undefined;
  static from(error: unknown): LlmErrorInfo;
}
class MaxTokensErrorInfo extends LlmErrorInfo {}
class AbortedErrorInfo extends LlmErrorInfo {}
class ContextOverflowErrorInfo extends LlmErrorInfo {}
class UnknownErrorInfo extends LlmErrorInfo {}

interface LlmUsage {
  readonly inputTokens: number;
  readonly outputTokens?: number; // Measured reply tokens; absent when unreported.
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly totalTokens: number;
}

interface LlmRequest {
  readonly messages: readonly Message[];
  readonly signal?: AbortSignal;
}

interface LlmErrorRetryOptions {
  readonly afterMs?: number;
}

type LlmErrorOptions = ErrorOptions & { readonly retry?: LlmErrorRetryOptions };

class LlmError extends Error {
  readonly info: LlmErrorInfo;
  constructor(info: LlmErrorInfo | string, options?: LlmErrorOptions);
}

abstract class ToolDeclaration extends ExtensibleVariants {
  readonly name: string;
  readonly description: string;
}
class FunctionToolDeclaration extends ToolDeclaration {
  readonly parameters: Record<string, unknown>;
}
interface ToolGrammar {
  readonly syntax: string;
  readonly definition: string;
}
class FreeformToolDeclaration extends ToolDeclaration {
  readonly grammar?: ToolGrammar;
}

abstract class ContentBlock extends ExtensibleVariants {}
class TextBlock extends ContentBlock {
  readonly text: string;
}
class ThinkingBlock extends ContentBlock {
  readonly thinking: string;
  readonly signature?: string;
  readonly redacted?: boolean;
}
abstract class MediaBlock extends ContentBlock {
  readonly mimeType: string;
  readonly data?: string;
  readonly url?: string;
  readonly fileId?: string;
  readonly filename?: string;
}
class ImageBlock extends MediaBlock {
  readonly width?: number;
  readonly height?: number;
  readonly detail?: "auto" | "low" | "high" | "original";
}
class VideoBlock extends MediaBlock {
  readonly width?: number;
  readonly height?: number;
  readonly durationMs?: number;
}
class AudioBlock extends MediaBlock {
  readonly durationMs?: number;
}
class DocumentBlock extends MediaBlock {
  readonly title?: string;
  readonly pageCount?: number;
  readonly purpose?: string;
}
class ToolCallBlock extends ContentBlock {
  readonly id: string;
  readonly name: string;
  readonly arguments: string;
  readonly thoughtSignature?: string;
}

class MessageMeta extends ExtensibleFields {}

abstract class Message extends ExtensibleVariants<{
  readonly id?: string;
  readonly meta?: MessageMeta;
}> {
  readonly id: string;
  readonly meta: MessageMeta;
}

abstract class ContentMessage extends Message {
  readonly content: readonly ContentBlock[];
}

class SystemMessage extends ContentMessage {
  readonly sectionId?: string; // writes or replaces the section with the same ID; empty content removes it; appends to base system prompt when omitted
}

function snapshotSystemPrompt(messages: readonly SystemMessage[]): readonly SystemMessage[]; // retains the base prompt and active sections at the cut point

class DeveloperMessage extends ContentMessage {}
class UserMessage extends ContentMessage {}
class AssistantMessage extends ContentMessage {
  readonly provider: string;
  readonly model: string;
  readonly replayState?: unknown;
}
class ToolResultMessage extends ContentMessage {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly isError?: boolean;
  readonly pending?: boolean;
}

abstract class LlmChunk extends ExtensibleVariants {}
class StreamStartChunk extends LlmChunk {}
class StreamRetryChunk extends LlmChunk {
  readonly attempt: number;
  readonly maxRetries: number;
  readonly delayMs: number;
  readonly message: string;
}
class StreamFinishChunk extends LlmChunk {
  readonly response: LlmResponse;
}
abstract class BlockChunk extends LlmChunk {
  readonly index: number;
}
abstract class BlockStartChunk extends BlockChunk {}
abstract class BlockDeltaChunk extends BlockChunk {}
abstract class BlockEndChunk extends BlockChunk {
  readonly block: ContentBlock;
}
class TextStartChunk extends BlockStartChunk {}
class TextDeltaChunk extends BlockDeltaChunk {
  readonly delta: string;
}
class TextEndChunk extends BlockEndChunk {
  readonly block: TextBlock;
}
class ThinkingStartChunk extends BlockStartChunk {}
class ThinkingDeltaChunk extends BlockDeltaChunk {
  readonly delta: string;
}
class ThinkingEndChunk extends BlockEndChunk {
  readonly block: ThinkingBlock;
}
class ToolCallStartChunk extends BlockStartChunk {
  readonly id: string;
  readonly name: string;
}
class ToolCallDeltaChunk extends BlockDeltaChunk {
  readonly delta: string;
}
class ToolCallEndChunk extends BlockEndChunk {
  readonly block: ToolCallBlock;
}

function mergeStreamChunk(
  message: AssistantMessage | undefined,
  chunk: LlmChunk,
): AssistantMessage | undefined; // merges a stream chunk into AssistantMessage
```
