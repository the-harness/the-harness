import { ImagePayloadErrorInfo, LlmError } from "@harness/llm";

const MAX_REQUEST_BYTES = 25 * 1024 * 1024;
const TARGET_REQUEST_BYTES = 15 * 1024 * 1024;

type JsonObject = Record<string, unknown>;
interface InlineImage {
  readonly parent: unknown[];
  readonly index: number;
  readonly path: string;
  readonly bytes: number;
  readonly textType: "text" | "input_text";
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInlineImage(block: JsonObject): boolean {
  if (block.type === "image" && isObject(block.source)) {
    return block.source.type === "base64" && typeof block.source.data === "string";
  }
  const url = isObject(block.image_url) ? block.image_url.url : block.image_url;
  if ((block.type === "image_url" || block.type === "input_image") && typeof url === "string") {
    return url.startsWith("data:image/");
  }
  const inline = block.inlineData ?? block.inline_data;
  return isObject(inline) && typeof inline.data === "string" &&
    String(inline.mimeType ?? inline.mime_type).startsWith("image/");
}

function findImages(value: unknown, path = "$", images: InlineImage[] = []): InlineImage[] {
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      const location = `${path}[${index}]`;
      if (isObject(item) && isInlineImage(item)) {
        images.push({ parent: value, index, path: location,
          bytes: Buffer.byteLength(JSON.stringify(item)),
          textType: item.type === "input_image" ? "input_text" : "text" });
      } else {
        findImages(item, location, images);
      }
    });
  } else if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) findImages(item, `${path}.${key}`, images);
  }
  return images;
}

function omitImage(image: InlineImage): void {
  const text = `[Image omitted from this request; original image remains in conversation history; request location: ${image.path}]`;
  const original = image.parent[image.index] as JsonObject;
  image.parent[image.index] = original.inlineData || original.inline_data
    ? { text }
    : { type: image.textType, text };
}

export async function requestWithImageBudget(
  body: string,
  send: (body: string) => Promise<Response>,
  signal?: AbortSignal | null,
): Promise<Response> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return send(body);
  }
  const images = findImages(parsed).sort((a, b) => b.bytes - a.bytes);
  if (images.length === 0) return send(body);
  let remaining = images.length;
  const originalBytes = Buffer.byteLength(body);
  if (originalBytes > MAX_REQUEST_BYTES) {
    for (const image of images) {
      omitImage(image);
      remaining--;
      body = JSON.stringify(parsed);
      if (Buffer.byteLength(body) <= TARGET_REQUEST_BYTES) break;
    }
    if (Buffer.byteLength(body) > TARGET_REQUEST_BYTES) {
      throw new LlmError(ImagePayloadErrorInfo.create({
        message: "Image request still exceeds 15 MiB after omitting inline images; text and tool output were retained.",
        requestBytes: originalBytes,
        targetBytes: TARGET_REQUEST_BYTES,
      }));
    }
  }
  signal?.throwIfAborted();
  const response = await send(body);
  if (response.ok || remaining === 0 || ![400, 413, 415, 422].includes(response.status)) return response;
  const diagnostic = await response.clone().text();
  const imageRejected = /image|vision|base64/i.test(diagnostic) &&
    /invalid|unsupported|format|decode|too large|too many|exceed|size|resolution|dimension/i.test(diagnostic);
  if (response.status !== 413 && !imageRejected) return response;
  // One image-free retry prevents repeated provider rejection from looping.
  for (const image of findImages(parsed)) omitImage(image);
  signal?.throwIfAborted();
  await response.body?.cancel();
  return send(JSON.stringify(parsed));
}
