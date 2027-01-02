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
const IncompleteField: FieldKey<MessageMeta, LlmErrorInfo>; // set on a reply that ended early; holds the error that cut it off (aborted, max_tokens)
class ImagePayloadErrorInfo extends LlmErrorInfo {
  readonly requestBytes: number; // Serialized byte size of the original image request
  readonly targetBytes: number; // Request size limit after omitting images
}

// Extensible: core and provider packages attach usage metrics via LlmUsage.defineField(...).
class LlmUsage extends ExtensibleFields {}
const InputTokensField: FieldKey<LlmUsage, number>; // uncached net input tokens
const OutputTokensField: FieldKey<LlmUsage, number>; // total output tokens (including reasoning)
const CacheReadTokensField: FieldKey<LlmUsage, number>; // cached input tokens read
const CacheWriteTokensField: FieldKey<LlmUsage, number>; // cache write tokens
const ReasoningTokensField: FieldKey<LlmUsage, number>; // reasoning tokens (subset of output)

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
class FreeformToolDeclaration extends FunctionToolDeclaration {
  readonly grammar?: ToolGrammar;
  readonly freeformDescription?: string;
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
type MessageId = Branded<"MessageId">;
type ToolCallId = Branded<"ToolCallId">;

class ToolCallBlock extends ContentBlock {
  readonly id: ToolCallId;
  readonly name: string;
  readonly arguments: string;
}

class MessageMeta extends ExtensibleFields {}

abstract class Message extends ExtensibleVariants {
  readonly id: MessageId;
  readonly meta: MessageMeta;
  readonly triggersStep: boolean; // true starts a new agent-loop step when the message is pending
}

abstract class ContentMessage extends Message {
  readonly content: readonly ContentBlock[];
}

class SystemMessage extends ContentMessage {
  readonly sectionId?: string; // writes or replaces the section with the same ID; empty content removes it; appends to base system prompt when omitted
  readonly triggersStep: boolean; // always false
}

function snapshotSystemPrompt(messages: readonly SystemMessage[]): readonly SystemMessage[]; // retains the base prompt and active sections at the cut point

class DeveloperMessage extends ContentMessage {
  readonly triggersStep: boolean; // always false
}
class UserMessage extends ContentMessage {
  readonly triggersStep: boolean; // defaults to true; set false for supplementary messages
}
class AssistantMessage extends ContentMessage {
  readonly provider: string;
  readonly model: string;
  readonly triggersStep: boolean; // always false
}
class ToolResultMessage extends ContentMessage {
  readonly toolCallId: ToolCallId;
  readonly toolName: string;
  readonly isError: boolean; // defaults to false
  readonly pending?: boolean;
  readonly triggersStep: boolean; // defaults to true; set false for non-triggering updates
}
class ToolResultErrorMessage extends ToolResultMessage {
  readonly isError: true;
}

abstract class LlmChunk extends ExtensibleVariants {}
class StreamStartChunk extends LlmChunk {}
class StreamRetryChunk extends LlmChunk {
  readonly attempt: number;
  readonly maxRetries: number;
  readonly delayMs: number;
  readonly message: string;
}
class StreamAttemptUsageChunk extends LlmChunk {
  readonly usage: LlmUsage;
  readonly attempt: number;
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
  readonly id: ToolCallId;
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

function projectPendingToolResults<T extends LlmRequest>(
  request: T,
  supportsAsyncTools: boolean,
): T; // degrades extra pending ToolResultMessages per toolCallId into <system-reminder> UserMessages for non-async providers

// @harness/llm/access
const messagePrincipalField: FieldKey<MessageMeta, AccessPrincipal>; // Server-stamped sender identity for non-Owner messages
```
