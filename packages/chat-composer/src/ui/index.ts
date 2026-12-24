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

const DRAFT_WRITE_DELAY_MS = 250;

export interface UiComposerDelivery {
  readonly message?: UserMessage; // absent without new input, which advances the next queued group
  readonly steer: boolean;
}

// Extensible interface: registers composer submit hooks.
export interface UiComposerHooks {
  readonly validateSend: HookSlot<void, string | undefined | Promise<string | undefined>>;
  readonly submitMessage: HookSlot<void>;
  // Delivers submitted input; the terminal starts a draft session.
  readonly deliver: HookSlot<UiComposerDelivery, Promise<void>>;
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
    validateSend: new HookSlot(),
    submitMessage: new HookSlot(),
    deliver: new HookSlot(),
  };

  readonly draft: WritableComputedRef<readonly ContentBlock[]>;
  // The first message of a draft session, held until the session's queue takes it.
  readonly startingMessage: ComputedRef<UserMessage | undefined>;
  readonly notice: ShallowRef<string> = shallowRef("");
  readonly focusRequest: ShallowRef<{ readonly seq: number; readonly atEnd?: boolean } | undefined> =
    shallowRef();

  private focusSeq = 0;
  private readonly transport = inject(TransportClient);
  private readonly starting = shallowRef<UserMessage | undefined>();
  private readonly optimisticInputs = shallowReactive(
    new Map<MessageId, ReturnType<typeof setTimeout>>(),
  );
  private readonly draftRpc = inject(RpcClientService).use(ComposerDraftRpcContract);
  private readonly sessions = inject(UiSessionManagerService);
  private readonly access = optionalInject(UiAccessService);
  private readonly draftBlocks = shallowRef<readonly ContentBlock[]>([]);
  private hasLocalDraftEdit = false;
  private disposed = false;
  private draftWriteTimer: ReturnType<typeof setTimeout> | undefined;
  private draftWriteQueue: Promise<void> = Promise.resolve();

  constructor(private readonly sessionId: SessionId) {
    this.startingMessage = computed(() => this.starting.value);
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

  send(input?: readonly ContentBlock[] | UserMessage): Promise<boolean> {
    return this.submitInput(input, false);
  }

  steer(input?: readonly ContentBlock[] | UserMessage): Promise<boolean> {
    return this.submitInput(input, true);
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

  takeStartingMessage(): UserMessage | undefined {
    const message = this.starting.value;
    this.starting.value = undefined;
    return message;
  }

  requestFocus(options?: { atEnd?: boolean }): void {
    this.focusRequest.value = { seq: ++this.focusSeq, atEnd: options?.atEnd };
  }

  private async submitInput(
    input: readonly ContentBlock[] | UserMessage | undefined,
    steer: boolean,
  ): Promise<boolean> {
    if (!this.hasSession()) return false;
    const blocked = await this.hooks.validateSend.run(undefined, () => undefined);
    if (this.disposed || !this.hasSession()) return false;
    this.notice.value = blocked ?? "";
    if (blocked) return false;

    const message = input instanceof UserMessage ? input : this.submitDraft(input);
    this.didSubmitMessage();
    await this.hooks.deliver.run({ message, steer }, (delivery) => this.startDraft(delivery));
    return true;
  }

  private async startDraft({ message }: UiComposerDelivery): Promise<void> {
    if (!message || this.starting.value) return;
    this.starting.value = message;
    this.markOptimisticStart(message.id);
    this.notice.value = "";
    try {
      await this.sessions.undraft(this.sessionId);
    } catch (error) {
      if (this.takeStartingMessage() === message) this.draft.value = message.content;
      this.notice.value = `Request failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  private resolveInputBlocks(content?: readonly ContentBlock[]): ContentBlock[] {
    const draftBlocks = this.draft.value;
    const draftText = getDraftText(draftBlocks).trim();
    const blocks: ContentBlock[] = [];
    const hasTextBlock =
      content?.some((block) => block instanceof TextBlock && block.text.trim().length > 0) ?? false;
    if (!hasTextBlock && draftText.length > 0) {
      blocks.push(TextBlock.create({ text: draftText }));
    }
    if (content) {
      for (const block of content) {
        if (block instanceof TextBlock && block.text.trim().length === 0) continue;
        blocks.push(block);
      }
    }
    if (!content?.some((block) => block instanceof ImageBlock)) {
      blocks.push(...draftBlocks.filter((block) => !(block instanceof TextBlock)));
    }
    return blocks;
  }

  private didSubmitMessage(): void {
    try {
      this.hooks.submitMessage.run(undefined);
    } catch (error) {
      console.error(error);
    }
  }

  private hasSession(): boolean {
    return this.sessions.sessions.value.some((item) => item.id === this.sessionId);
  }

  private submitDraft(input?: readonly ContentBlock[]): UserMessage | undefined {
    const blocks = this.resolveInputBlocks(input);
    if (!blocks.length) return;
    const message = UserMessage.create({ content: blocks });
    message.meta.set(ChatTimestampField, Date.now());
    this.clearDraft();
    return message;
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
  if (starting) queues.push("pending", [starting]);
  composer.hooks.deliver.use(async ({ message, steer }) => {
    const running = chatControl.isRunning.value;
    if (!message) {
      if (!running && queues.pending.value.length > 0) {
        chatControl.resume();
      } else {
        queues.steerQueued(0);
      }
    } else if (!steer && (running || queues.queue.value.length > 0)) {
      queues.push("queue", [message]);
    } else {
      if (!running) {
        chatControl.resume();
        composer.markOptimisticStart(message.id);
      }
      queues.push("pending", [message]);
      if (running) chatControl.steer();
    }
  });
});

export { default as ChatComposer } from "./components/ChatComposer.vue";
export type { ComposerHistoryNavigator } from "./components/ChatComposer.vue";
export {
  ChatComposerAboveInputSlot,
  ChatComposerContextKey,
  ChatComposerFooterSlot,
  ChatComposerHeaderSlot,
  ChatComposerOverflowKey,
  ChatComposerToolbarLeftSlot,
  ChatComposerToolbarRightSlot,
  ChatInputNotificationSlot,
  type ChatComposerContext,
} from "./slots.ts";
