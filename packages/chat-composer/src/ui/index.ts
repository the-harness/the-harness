import { SessionAccessResource, SessionPromptCapability } from "@harness/session-manager/access";
import { UiAccessService } from "@harness/access/ui";
import { UiChatControlService } from "@harness/chat-control/ui";
import { UiChatQueueService } from "@harness/chat-queue/ui";
import { ChatTimestampField } from "@harness/chat-transcript/types";
import { defineSetup, inject, onServiceInit, optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import {
  ContentBlock,
  extractText,
  TextBlock,
  ImageBlock,
  UserMessage,
  type MessageId,
} from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { UiSessionDraftService } from "@harness/session-draft/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { TransportClient } from "@harness/transport";
import {
  computed,
  onScopeDispose,
  shallowReactive,
  shallowRef,
  watch,
  type ComputedRef,
  type ShallowRef,
  type WritableComputedRef,
} from "vue";
import { ComposerDraftRpcContract } from "../contract.ts";
import { isInlineBlock, isPlainTextBlock, normalizeInlineBlocks } from "./blocks.ts";
import type { ComposerSelection } from "./slots.ts";

const DRAFT_WRITE_DELAY_MS = 250;

export interface UiComposerDelivery {
  readonly messages: readonly UserMessage[]; // empty without new input, which advances the next queued group
  readonly steer: boolean;
}

// Extensible interface: registers composer submit and keydown hooks.
export interface UiComposerHooks {
  // Middleware chain for send/steer submission; return false to block, return true when handled.
  readonly submit: HookSlot<UiComposerDelivery, Promise<boolean>>;
  // Middleware chain for non-IME keydown events; call next() to pass through to default composer key handling.
  readonly keydown: HookSlot<KeyboardEvent>;
}

export function getDraftText(blocks: readonly ContentBlock[]): string {
  return extractText(blocks);
}

export function withDraftText(
  blocks: readonly ContentBlock[],
  text: string,
): readonly ContentBlock[] {
  const attachments = blocks.filter((block) => !(block instanceof TextBlock));
  return text.length > 0 ? [TextBlock.create({ text }), ...attachments] : attachments;
}

export class UiComposerService {
  readonly hooks: UiComposerHooks = {
    submit: new HookSlot(),
    keydown: new HookSlot(),
  };

  readonly draft: WritableComputedRef<readonly ContentBlock[]>;
  // The first message of a draft session, held until the session's queue takes it.
  readonly startingMessage: ComputedRef<UserMessage | undefined>;
  readonly notice: ShallowRef<string> = shallowRef("");
  readonly focusRequest: ShallowRef<{ readonly seq: number; readonly atEnd?: boolean } | undefined> =
    shallowRef();
  readonly isFocused: ShallowRef<boolean> = shallowRef(false);
  readonly isEditingQueue: ShallowRef<boolean> = shallowRef(false);
  readonly attachmentStatus: ShallowRef<string> = shallowRef("");
  readonly selection: ShallowRef<ComposerSelection | undefined> = shallowRef();
  readonly activePopup: ShallowRef<{ readonly id: string; readonly activeDescendant?: string } | undefined> =
    shallowRef();

  private focusSeq = 0;
  private readonly transport = inject(TransportClient);
  private readonly starting = shallowRef<readonly UserMessage[] | undefined>();
  private readonly optimisticInputs = shallowReactive(
    new Map<MessageId, ReturnType<typeof setTimeout>>(),
  );
  private readonly draftRpc = inject(RpcClientService).use(ComposerDraftRpcContract);
  private readonly sessions = inject(UiSessionManagerService);
  private readonly drafts = optionalInject(UiSessionDraftService);
  private readonly access = optionalInject(UiAccessService);
  private readonly draftBlocks = shallowRef<readonly ContentBlock[]>([]);
  private hasLocalDraftEdit = false;
  private disposed = false;
  private draftWriteTimer: ReturnType<typeof setTimeout> | undefined;
  private draftWriteQueue: Promise<void> = Promise.resolve();

  constructor(private readonly sessionId: SessionId) {
    this.startingMessage = computed(() => this.starting.value?.[0]);
    this.draft = computed({
      get: () => this.draftBlocks.value,
      set: (blocks: readonly ContentBlock[]) => {
        this.hasLocalDraftEdit = true;
        this.draftBlocks.value = blocks;
        this.scheduleDraftWrite();
      },
    });

    onServiceInit(() => {
      let draftLoaded = false;
      watch(
        () => this.canSyncDraft(),
        (allowed) => {
          if (!allowed || draftLoaded) return;
          draftLoaded = true;
          void this.loadDraft();
        },
        { immediate: true },
      );
    });

    const flushPending = () => {
      if (this.draftWriteTimer === undefined) return;
      clearTimeout(this.draftWriteTimer);
      this.draftWriteTimer = undefined;
      this.enqueueDraftWrite(this.draftBlocks.value);
    };
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", flushPending);
    }

    onScopeDispose(() => {
      for (const timer of this.optimisticInputs.values()) clearTimeout(timer);
      this.disposed = true;
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", flushPending);
      }
      flushPending();
    });
  }

  send(messages?: readonly UserMessage[]): Promise<boolean> {
    return this.submitInput(messages, false);
  }

  steer(messages?: readonly UserMessage[]): Promise<boolean> {
    return this.submitInput(messages, true);
  }

  createDraftMessage(input?: readonly ContentBlock[]): UserMessage | undefined {
    const blocks = this.resolveInputBlocks(input);
    if (!blocks.length) return;
    const message = UserMessage.create({ content: blocks });
    message.meta.set(ChatTimestampField, Date.now());
    return message;
  }

  isInputInOptimisticWindow(id: MessageId): boolean {
    return this.optimisticInputs.has(id);
  }

  markOptimisticStart(id: MessageId): void {
    if (this.optimisticInputs.has(id)) return;
    this.optimisticInputs.set(
      id,
      setTimeout(() => this.optimisticInputs.delete(id), this.transport.optimisticWindowMs.value),
    );
  }

  takeStartingMessage(): readonly UserMessage[] | undefined {
    const starting = this.starting.value;
    this.starting.value = undefined;
    return starting;
  }

  requestFocus(options?: { atEnd?: boolean }): void {
    this.focusRequest.value = { seq: ++this.focusSeq, atEnd: options?.atEnd };
  }

  private async submitInput(
    messages: readonly UserMessage[] = [],
    steer: boolean,
  ): Promise<boolean> {
    if (!this.hasSession()) return false;
    const snapshot = this.draftBlocks.value;
    const handled = await this.hooks.submit.run({ messages, steer }, async (delivery) => {
      if (this.disposed || !this.hasSession()) return false;
      this.notice.value = "";
      await this.startDraft(delivery);
      return true;
    });
    if (handled && this.draftBlocks.value === snapshot && this.draftBlocks.value.length > 0) {
      this.clearDraft();
    }
    return handled;
  }

  private async startDraft({ messages }: UiComposerDelivery): Promise<void> {
    if (messages.length === 0 || this.starting.value) return;
    this.starting.value = messages;
    this.markOptimisticStart(messages[0]!.id);
    this.notice.value = "";
    try {
      await this.drafts?.undraft(this.sessionId);
    } catch (error) {
      if (this.takeStartingMessage() === messages) this.draft.value = messages[0]!.content;
      this.notice.value = `Request failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  private resolveInputBlocks(content?: readonly ContentBlock[]): ContentBlock[] {
    const draftBlocks = this.draft.value;
    const blocks: ContentBlock[] = [];
    const hasInline = content?.some((block) => isInlineBlock(block)) ?? false;
    if (content) {
      for (const block of content) {
        if (isPlainTextBlock(block) && block.text.trim().length === 0) continue;
        blocks.push(block);
      }
    } else if (!hasInline) {
      const inline = normalizeInlineBlocks(
        draftBlocks.filter((block) => isInlineBlock(block)),
      );
      if (inline.length === 1 && isPlainTextBlock(inline[0]!)) {
        const trimmed = inline[0]!.text.trim();
        if (trimmed.length > 0) blocks.push(TextBlock.create({ text: trimmed }));
      } else {
        blocks.push(...inline);
      }
    }
    if (!content?.some((block) => block instanceof ImageBlock)) {
      blocks.push(...draftBlocks.filter((block) => !(block instanceof TextBlock)));
    }
    return blocks;
  }

  private hasSession(): boolean {
    return !this.disposed;
  }

  private async loadDraft(): Promise<void> {
    try {
      const blocks = await this.draftRpc.get();
      if (this.hasLocalDraftEdit || this.disposed) return;
      this.draftBlocks.value = blocks;
    } catch {
      // Ignore when the host does not provide chat draft persistence (e.g. minimal fixtures).
    }
  }

  private scheduleDraftWrite(): void {
    if (this.draftWriteTimer !== undefined) clearTimeout(this.draftWriteTimer);
    this.draftWriteTimer = setTimeout(() => {
      this.draftWriteTimer = undefined;
      this.enqueueDraftWrite(this.draftBlocks.value);
    }, DRAFT_WRITE_DELAY_MS);
  }

  private canSyncDraft(): boolean {
    return (
      this.access?.can(
        SessionPromptCapability.create(),
        SessionAccessResource.create({ sessionId: this.sessionId }),
      ) ?? true
    );
  }

  private enqueueDraftWrite(blocks: readonly ContentBlock[]): void {
    if (!this.canSyncDraft()) return;
    const snapshot = [...blocks];
    this.draftWriteQueue = this.draftWriteQueue
      .then(() => this.draftRpc.set({ blocks: snapshot }))
      .catch(() => {});
  }

  private clearDraft(): void {
    this.hasLocalDraftEdit = true;
    if (this.draftWriteTimer !== undefined) {
      clearTimeout(this.draftWriteTimer);
      this.draftWriteTimer = undefined;
    }
    this.draftBlocks.value = [];
    this.enqueueDraftWrite([]);
  }
}

// Routes composer input through the queue of a non-draft session.
export const useComposerQueueDelivery = defineSetup(() => {
  const composer = inject(UiComposerService);
  const queues = inject(UiChatQueueService);
  const chatControl = inject(UiChatControlService);
  const starting = composer.takeStartingMessage();
  if (starting) {
    void queues.submit(starting).catch((error: unknown) => {
      composer.notice.value = error instanceof Error ? error.message : String(error);
    });
  }
  composer.hooks.submit.use(async ({ messages, steer }) => {
    const lead = messages[0];
    const running = chatControl.isRunning.value;
    if (lead && !running && (steer || queues.queue.value.length === 0)) {
      composer.markOptimisticStart(lead.id);
    }
    try {
      await queues.submit(messages, steer);
      return true;
    } catch (error) {
      composer.notice.value = error instanceof Error ? error.message : String(error);
      return false;
    }
  });
});

export { default as ChatComposer } from "./components/ChatComposer.vue";
export type { ComposerHistoryNavigator } from "./components/ChatComposer.vue";
export {
  getInlineLogicalLength,
  getInlineLogicalText,
  hasInlineContent,
  isInlineBlock,
  isPlainTextBlock,
  normalizeInlineBlocks,
  spliceInlineBlocks,
} from "./blocks.ts";
export {
  ChatComposerAboveInputSlot,
  ChatComposerFooterSlot,
  ChatComposerHeaderSlot,
  ChatComposerOverflowKey,
  ChatComposerPopupSlot,
  ChatComposerToolbarLeftSlot,
  ChatComposerToolbarRightSlot,
  ChatInputNotificationSlot,
  type ComposerSelection,
} from "./slots.ts";
