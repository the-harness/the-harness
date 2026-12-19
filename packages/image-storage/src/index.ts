import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { optionalInject } from "@harness/di";
import { ImageProcessorService, type ImageNormalizeOptions } from "@harness/image-processor";
import { ContentBlock, ContentMessage, ImageBlock, Message, TextBlock } from "@harness/llm";
import { type UploadedImageMeta } from "./contract.ts";

export { ImageRpcContract, UploadedImageMeta } from "./contract.ts";

const MAX_INPUT_IMAGE_BYTES = 50 * 1024 * 1024;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

const EXT_TO_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

const IMAGE_ID_PATTERN = /^([a-f0-9]{64})\.(png|jpg|jpeg|gif|webp)$/;

interface CachedImage {
  readonly data: Buffer;
  readonly mimeType: string;
}

class ImageLruCache {
  private readonly entries = new Map<string, CachedImage>();
  private totalBytes = 0;

  get(id: string): CachedImage | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    this.entries.delete(id);
    this.entries.set(id, entry);
    return entry;
  }

  set(id: string, entry: CachedImage): void {
    if (entry.data.byteLength > MAX_CACHE_BYTES) return;
    const existing = this.entries.get(id);
    if (existing) {
      this.totalBytes -= existing.data.byteLength;
      this.entries.delete(id);
    }
    this.entries.set(id, entry);
    this.totalBytes += entry.data.byteLength;

    while (this.totalBytes > MAX_CACHE_BYTES) {
      const oldest = this.entries.entries().next();
      if (oldest.done) break;
      const [oldestId, oldestEntry] = oldest.value;
      this.entries.delete(oldestId);
      this.totalBytes -= oldestEntry.data.byteLength;
    }
  }
}

export class ImageStorageService {
  private readonly processor = optionalInject(ImageProcessorService) ?? new ImageProcessorService();
  private readonly attachmentsDir: string;
  private readonly cache = new ImageLruCache();

  constructor(attachmentsDir?: string) {
    this.attachmentsDir = attachmentsDir ?? join(tmpdir(), "harness-attachments", randomUUID());
  }

  async save(
    buffer: Buffer,
    mimeType: string,
    filename?: string,
    options?: ImageNormalizeOptions,
  ): Promise<UploadedImageMeta> {
    if (buffer.byteLength === 0) {
      throw new Error("Image file is empty");
    }
    if (buffer.byteLength > MAX_INPUT_IMAGE_BYTES) {
      throw new Error(
        `Image exceeds ${Math.round(MAX_INPUT_IMAGE_BYTES / (1024 * 1024))} MB limit`,
      );
    }

    const normalized = await this.processor.normalize(buffer, mimeType, options);
    const ext = MIME_TO_EXT[normalized.mimeType];
    if (!ext) {
      throw new Error(`Unsupported normalized image type: ${normalized.mimeType}`);
    }

    const hash = createHash("sha256").update(normalized.data).digest("hex");
    const id = `${hash}.${ext}`;
    await writeReadOnlyObject(this.objectPath(id), normalized.data);

    this.cache.set(id, { data: normalized.data, mimeType: normalized.mimeType });

    return {
      id,
      mimeType: normalized.mimeType,
      filename,
      bytes: normalized.data.byteLength,
      width: normalized.width,
      height: normalized.height,
      originalWidth: normalized.originalWidth,
      originalHeight: normalized.originalHeight,
    };
  }

  async persistMessage<T extends Message>(message: T): Promise<T> {
    if (!(message instanceof ContentMessage)) return message;
    const content: ContentBlock[] = [];
    let changed = false;
    for (const block of message.content) {
      if (!(block instanceof ImageBlock) || (!block.data && !block.url?.startsWith("data:"))) {
        content.push(block);
        continue;
      }
      const dataUrl = block.url?.match(/^data:([^;,]+);base64,([\s\S]+)$/);
      const data = block.data ?? dataUrl?.[2];
      if (!data) throw new Error("Image data URL must contain base64 image data");
      const saved = await this.save(
        Buffer.from(data, "base64"),
        dataUrl?.[1] ?? block.mimeType,
        block.filename,
      );
      content.push(ImageBlock.create({
        ...block,
        data: undefined,
        url: undefined,
        fileId: saved.id,
        mimeType: saved.mimeType,
        width: saved.width,
        height: saved.height,
      }));
      changed = true;
    }
    return changed ? replaceContent(message, content) : message;
  }

  async hydrateMessage<T extends Message>(message: T): Promise<T> {
    if (!(message instanceof ContentMessage)) return message;
    let changed = false;
    const content: ContentBlock[] = [];
    for (const block of message.content) {
      if (
        !(block instanceof ImageBlock) || block.data || !block.fileId ||
        !IMAGE_ID_PATTERN.test(block.fileId)
      ) {
        content.push(block);
        continue;
      }
      const image = await this.readBase64(block.fileId);
      content.push(
        image
          ? ImageBlock.create({ ...block, fileId: undefined, data: image.data, mimeType: image.mimeType })
          : TextBlock.create({
              text: `[Image unavailable: ${block.filename ?? block.fileId}; storage reference: ${block.fileId}]`,
            }),
      );
      changed = true;
    }
    return changed ? replaceContent(message, content) : message;
  }

  filePath(id: string): string | undefined {
    if (!IMAGE_ID_PATTERN.test(id)) return undefined;
    const target = this.objectPath(id);
    return existsSync(target) ? target : undefined;
  }

  async read(id: string): Promise<{ readonly data: Buffer; readonly mimeType: string } | null> {
    const mimeType = parseMimeType(id);
    if (!mimeType) return null;

    const cached = this.cache.get(id);
    if (cached) return cached;

    try {
      const data = await readFile(this.objectPath(id));
      const entry = { data, mimeType };
      this.cache.set(id, entry);
      return entry;
    } catch {
      return null;
    }
  }

  async readBase64(
    id: string,
  ): Promise<{ readonly data: string; readonly mimeType: string } | null> {
    const result = await this.read(id);
    if (!result) return null;
    return {
      data: result.data.toString("base64"),
      mimeType: result.mimeType,
    };
  }

  private objectPath(id: string): string {
    return join(this.attachmentsDir, id.slice(0, 2), id);
  }
}

function parseMimeType(id: string): string | undefined {
  const match = IMAGE_ID_PATTERN.exec(id);
  const ext = match?.[2];
  return ext ? EXT_TO_MIME[ext] : undefined;
}

async function writeReadOnlyObject(target: string, data: Buffer): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  try {
    const existing = await stat(target);
    if (existing.size === data.byteLength) return;
  } catch {
    // Target does not exist yet.
  }

  const staged = `${target}.tmp-${randomUUID()}`;
  try {
    await writeFile(staged, data, { mode: 0o600 });
    await chmod(staged, 0o400);
    await rename(staged, target);
  } catch (error) {
    await unlink(staged).catch(() => {});
    throw error;
  }
}

function replaceContent<T extends Message>(message: T, content: readonly ContentBlock[]): T {
  return Message.deserialize({
    ...Message.serialize(message),
    content: content.map((block) => ContentBlock.serialize(block)),
  }) as T;
}
