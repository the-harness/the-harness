import { brand, type Branded } from "@harness/brand";
import { ExtensibleFields, ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";

export type MessageId = Branded<"MessageId">;
export type ToolCallId = Branded<"ToolCallId">;

export abstract class ContentBlock extends ExtensibleVariants {}

@variant("core:llm:text")
export class TextBlock extends ContentBlock.withFields({
  text: z.string(),
}) {}

@variant("core:llm:thinking")
export class ThinkingBlock extends ContentBlock.withFields({
  thinking: z.string(),
  signature: z.string().optional(),
  redacted: z.boolean().optional(),
}) {}

export abstract class MediaBlock extends ContentBlock.withFields({
  mimeType: z.string(),
  data: z.string().optional(),
  url: z.string().optional(),
  fileId: z.string().optional(),
  filename: z.string().optional(),
}) {}

@variant("core:llm:image")
export class ImageBlock extends MediaBlock.withFields({
  width: z.number().optional(),
  height: z.number().optional(),
  detail: z.enum(["auto", "low", "high", "original"]).optional(),
}) {}

@variant("core:llm:video")
export class VideoBlock extends MediaBlock.withFields({
  width: z.number().optional(),
  height: z.number().optional(),
  durationMs: z.number().optional(),
}) {}

@variant("core:llm:audio")
export class AudioBlock extends MediaBlock.withFields({
  durationMs: z.number().optional(),
}) {}

@variant("core:llm:document")
export class DocumentBlock extends MediaBlock.withFields({
  title: z.string().optional(),
  pageCount: z.number().optional(),
  purpose: z.string().optional(),
}) {}

@variant("core:llm:tool-call")
export class ToolCallBlock extends ContentBlock.withFields({
  id: z.custom<ToolCallId>((v) => typeof v === "string"),
  name: z.string(),
  arguments: z.string(),
}) {}

export class MessageMeta extends ExtensibleFields {}

export abstract class Message extends ExtensibleVariants.withFields({
  id: z
    .custom<MessageId>((v) => typeof v === "string")
    .default(() => brand<MessageId>(crypto.randomUUID())),
  triggersStep: z.boolean().default(false),
  meta: MessageMeta.schema().default(() => new MessageMeta()),
}) {}

export abstract class ContentMessage extends Message.withFields({
  content: z
    .array(z.lazy(() => ContentBlock.schema()) as z.ZodType<ContentBlock, ContentBlock>)
    .readonly(),
}) {}

@variant("core:llm:system")
export class SystemMessage extends ContentMessage.withFields({
  sectionId: z.string().optional(),
}) {}

@variant("core:llm:developer")
export class DeveloperMessage extends ContentMessage {}

@variant("core:llm:user")
export class UserMessage extends ContentMessage.withFields({
  triggersStep: z.boolean().default(true),
}) {}

@variant("core:llm:assistant")
export class AssistantMessage extends ContentMessage.withFields({
  provider: z.string(),
  model: z.string(),
}) {}

@variant("core:llm:tool")
export class ToolResultMessage extends ContentMessage.withFields({
  toolCallId: z.custom<ToolCallId>((v) => typeof v === "string"),
  toolName: z.string(),
  isError: z.boolean().default(false),
  pending: z.boolean().optional(),
  triggersStep: z.boolean().default(true),
}) {}

@variant("core:llm:tool:error")
export class ToolResultErrorMessage extends ToolResultMessage.withFields({
  isError: z.literal(true).default(true),
}) {}

export function extractText(content: readonly ContentBlock[]): string {
  let text = "";
  for (const block of content) {
    if (block instanceof TextBlock) {
      text += block.text;
    }
  }
  return text;
}
