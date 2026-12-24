import { CurrentScope, inject, onServiceInit, optionalInject } from "@harness/di";
import { ContentBlock, ContentMessage, MediaBlock, Message, TextBlock } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { SqliteService } from "@harness/sqlite";
import { sessionImagesTable } from "./schema.ts";

export interface SessionImageServiceOptions {
  readonly id?: string;
}

export class SessionImageService {
  readonly sessionId: SessionId;
  private readonly sqlite = inject(SqliteService);
  private readonly images = new Set<string>();

  constructor(options: SessionImageServiceOptions = {}) {
    const raw = options.id ?? optionalInject(CurrentScope)?.id;
    if (!raw) throw new Error("SessionImageService requires a session id");
    this.sessionId = (raw.startsWith("session:") ? raw.slice(8) : raw) as SessionId;

    onServiceInit(async () => {
      await this.sqlite.ensureTable(sessionImagesTable);
      const rows = await this.sqlite.read<{ readonly image_id: string }>(
        "SELECT image_id FROM session_images WHERE session_id = ?",
        this.sessionId,
      );
      for (const row of rows) {
        this.images.add(row.image_id);
      }
    });
  }

  add(imageId: string): void {
    if (!imageId || this.images.has(imageId)) return;
    this.sqlite.write(
      "INSERT OR IGNORE INTO session_images (session_id, image_id) VALUES (?, ?)",
      this.sessionId,
      imageId,
    );
    this.images.add(imageId);
  }

  recordMessage(message: Message, filter?: SessionImageService): void {
    if (!(message instanceof ContentMessage)) return;
    for (const block of message.content) {
      if (block instanceof MediaBlock && block.fileId && (!filter || filter.has(block.fileId))) {
        this.add(block.fileId);
      }
    }
  }

  redactMessage<T extends Message>(message: T): T {
    if (!(message instanceof ContentMessage)) return message;
    let changed = false;
    const content = message.content.map((block) => {
      if (block instanceof MediaBlock && block.fileId && !this.has(block.fileId)) {
        changed = true;
        return TextBlock.create({ text: `[Image unavailable: ${block.filename ?? block.fileId}]` });
      }
      return block;
    });
    return changed
      ? (Message.deserialize({
          ...Message.serialize(message),
          content: content.map((b) => ContentBlock.serialize(b)),
        }) as T)
      : message;
  }

  has(imageId: string): boolean {
    return this.images.has(imageId);
  }
}
