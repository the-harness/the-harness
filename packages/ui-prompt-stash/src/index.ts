import { optionalInject } from "@harness/di";
import { ContentBlock, extractText, ImageBlock, TextBlock } from "@harness/llm";
import { CrossTabSync, UiStorageService } from "@harness/ui-storage";
import type { SerializedVariant } from "@harness/variants";
import { computed, shallowReactive, type ComputedRef } from "vue";
import { z } from "zod";

const STORAGE_NAMESPACE = "core:ui-prompt-stash";
const MAX_STASH_ENTRIES = 50;

const serializedBlockSchema = z.custom<SerializedVariant>(
  (value) => typeof value === "object" && value !== null,
);

const storedEntrySchema = z.object({
  id: z.string(),
  blocks: z.array(serializedBlockSchema),
  createdAt: z.number(),
  updatedAt: z.number().optional(),
  pinned: z.boolean().optional(),
});

type StoredPromptStashEntry = z.infer<typeof storedEntrySchema>;

export interface PromptStashEntry {
  readonly id: string;
  readonly blocks: readonly ContentBlock[];
  readonly text: string;
  readonly imageCount: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly pinned: boolean;
}

function createStashId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `stash-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeBlocks(input: string | readonly ContentBlock[]): ContentBlock[] {
  if (typeof input === "string") {
    return input.trim().length > 0 ? [TextBlock.create({ text: input })] : [];
  }
  const hasInline = input.some(
    (block) => block instanceof TextBlock && (block.text.trim().length > 0 || Object.getPrototypeOf(block) !== TextBlock.prototype),
  );
  const inline = hasInline ? input.filter((block) => block instanceof TextBlock) : [];
  const attachments = input.filter((block) => !(block instanceof TextBlock));
  return [...inline, ...attachments];
}

function deserializeBlocks(rawBlocks: readonly SerializedVariant[]): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  for (const raw of rawBlocks) {
    try {
      blocks.push(ContentBlock.deserialize(raw));
    } catch {
      // Skip blocks that cannot be decoded by the current runtime.
    }
  }
  return blocks;
}

function serializeBlocks(blocks: readonly ContentBlock[]): SerializedVariant[] {
  return blocks.map((block) => ContentBlock.serialize(block));
}

function toEntry(stored: StoredPromptStashEntry): PromptStashEntry | undefined {
  const blocks = deserializeBlocks(stored.blocks);
  const text = extractText(blocks);
  const imageCount = blocks.filter((block) => block instanceof ImageBlock).length;
  if (text.trim().length === 0 && imageCount === 0 && blocks.length === 0) {
    return undefined;
  }
  return {
    id: stored.id,
    blocks,
    text,
    imageCount,
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt ?? stored.createdAt,
    pinned: Boolean(stored.pinned),
  };
}

function sortStoredEntries(items: readonly StoredPromptStashEntry[]): StoredPromptStashEntry[] {
  return [...items].sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (pinDiff !== 0) return pinDiff;
    return (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt);
  });
}

function enforceCap(items: readonly StoredPromptStashEntry[]): StoredPromptStashEntry[] {
  if (items.length <= MAX_STASH_ENTRIES) return [...items];
  const sorted = sortStoredEntries(items);
  // Evict oldest unpinned entries first, then oldest pinned entries if needed.
  const next = [...sorted];
  while (next.length > MAX_STASH_ENTRIES) {
    let evictIndex = -1;
    for (let i = next.length - 1; i >= 0; i--) {
      if (!next[i]?.pinned) {
        evictIndex = i;
        break;
      }
    }
    next.splice(evictIndex === -1 ? next.length - 1 : evictIndex, 1);
  }
  return next;
}

export function mergeStashIntoDraft(
  currentDraft: readonly ContentBlock[],
  stashBlocks: readonly ContentBlock[],
): readonly ContentBlock[] {
  const currentInline = currentDraft.filter((block) => block instanceof TextBlock);
  const stashInline = stashBlocks.filter((block) => block instanceof TextBlock);
  const hasCurrent = extractText(currentInline).trim().length > 0 || currentInline.length > 1;
  const hasStash = extractText(stashInline).trim().length > 0 || stashInline.length > 1;
  const mergedInline: ContentBlock[] =
    hasCurrent && hasStash
      ? [...currentInline, TextBlock.create({ text: "\n\n" }), ...stashInline]
      : hasCurrent
        ? currentInline
        : stashInline;

  const mergedAttachments: ContentBlock[] = [];
  const seenFileIds = new Set<string>();
  for (const block of [...currentDraft, ...stashBlocks]) {
    if (block instanceof TextBlock) continue;
    if (block instanceof ImageBlock && block.fileId) {
      if (seenFileIds.has(block.fileId)) continue;
      seenFileIds.add(block.fileId);
    }
    mergedAttachments.push(block);
  }

  return [...mergedInline, ...mergedAttachments];
}

export class UiPromptStashService {
  readonly entries: ComputedRef<readonly PromptStashEntry[]>;
  readonly count: ComputedRef<number>;

  private readonly storageState: { items: StoredPromptStashEntry[] };

  constructor() {
    const storage = optionalInject(UiStorageService);
    this.storageState = storage
      ? storage.use(
          STORAGE_NAMESPACE,
          {
            items: z.array(storedEntrySchema).default([]),
          },
          new CrossTabSync(),
        )
      : shallowReactive({ items: [] as StoredPromptStashEntry[] });

    this.entries = computed(() =>
      sortStoredEntries(this.storageState.items)
        .map(toEntry)
        .filter((entry): entry is PromptStashEntry => entry !== undefined),
    );
    this.count = computed(() => this.entries.value.length);
  }

  push(input: string | readonly ContentBlock[]): PromptStashEntry | undefined {
    const blocks = normalizeBlocks(input);
    if (blocks.length === 0) return undefined;
    const now = Date.now();
    const stored: StoredPromptStashEntry = {
      id: createStashId(),
      blocks: serializeBlocks(blocks),
      createdAt: now,
      updatedAt: now,
      pinned: false,
    };
    this.storageState.items = enforceCap([stored, ...this.storageState.items]);
    return toEntry(stored);
  }

  update(id: string, input: string | readonly ContentBlock[]): PromptStashEntry | undefined {
    const existing = this.storageState.items.find((item) => item.id === id);
    if (!existing) return undefined;

    let nextBlocks: ContentBlock[];
    if (typeof input === "string") {
      const existingAttachments = deserializeBlocks(existing.blocks).filter(
        (block) => !(block instanceof TextBlock),
      );
      nextBlocks = normalizeBlocks(
        input.trim().length > 0
          ? [TextBlock.create({ text: input }), ...existingAttachments]
          : existingAttachments,
      );
    } else {
      nextBlocks = normalizeBlocks(input);
    }

    if (nextBlocks.length === 0) {
      this.remove(id);
      return undefined;
    }

    const updated: StoredPromptStashEntry = {
      ...existing,
      blocks: serializeBlocks(nextBlocks),
      updatedAt: Date.now(),
    };
    this.storageState.items = sortStoredEntries(
      this.storageState.items.map((item) => (item.id === id ? updated : item)),
    );
    return toEntry(updated);
  }

  togglePin(id: string): void {
    const exists = this.storageState.items.some((item) => item.id === id);
    if (!exists) return;
    this.storageState.items = sortStoredEntries(
      this.storageState.items.map((item) =>
        item.id === id ? { ...item, pinned: !item.pinned } : item,
      ),
    );
  }

  take(id: string): PromptStashEntry | undefined {
    const target = this.entries.value.find((entry) => entry.id === id);
    if (!target) return undefined;
    this.remove(id);
    return target;
  }

  pop(): PromptStashEntry | undefined {
    const top = this.entries.value[0];
    if (!top) return undefined;
    this.remove(top.id);
    return top;
  }

  remove(id: string): void {
    const next = this.storageState.items.filter((item) => item.id !== id);
    if (next.length !== this.storageState.items.length) {
      this.storageState.items = next;
    }
  }

  restore(entries: readonly PromptStashEntry[]): void {
    if (entries.length === 0) return;
    const existingIds = new Set(this.storageState.items.map((item) => item.id));
    const additions: StoredPromptStashEntry[] = [];
    for (const entry of entries) {
      if (existingIds.has(entry.id)) continue;
      additions.push({
        id: entry.id,
        blocks: serializeBlocks(entry.blocks),
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
        pinned: entry.pinned,
      });
    }
    if (additions.length === 0) return;
    this.storageState.items = enforceCap([...additions, ...this.storageState.items]);
  }

  clear(): readonly PromptStashEntry[] {
    const snapshot = this.entries.value;
    if (snapshot.length > 0) {
      this.storageState.items = [];
    }
    return snapshot;
  }
}
