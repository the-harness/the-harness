import type { SessionId } from "@harness/session-manager/types";
import type { ComputedRef, InjectionKey, Ref } from "vue";
import { defineUiSlot } from "@harness/ui-di";

export interface ChatComposerContext {
  readonly inputEl: Readonly<Ref<HTMLTextAreaElement | undefined>>;
  readonly isEditingQueue: ComputedRef<boolean>;
  readonly isComposing: Readonly<Ref<boolean>>;
  readonly attachmentStatus: ComputedRef<string>;
  readonly hasDraftContent: ComputedRef<boolean>;
  focusInput(options?: { atEnd?: boolean }): void;
}

export const ChatComposerContextKey: InjectionKey<ChatComposerContext> = Symbol("chat-composer-context");
export const ChatComposerOverflowKey: InjectionKey<Ref<boolean>> = Symbol("chat-composer-overflow");
export const ChatComposerHeaderSlot = defineUiSlot<{ readonly sessionId?: SessionId }>();
export const ChatComposerAboveInputSlot = defineUiSlot<{ readonly sessionId?: SessionId }>();
export const ChatComposerToolbarLeftSlot = defineUiSlot<{ readonly sessionId?: SessionId }>();
export const ChatComposerToolbarRightSlot = defineUiSlot<{ readonly sessionId?: SessionId }>();
export const ChatComposerFooterSlot = defineUiSlot<{ readonly sessionId?: SessionId }>();
export const ChatInputNotificationSlot = defineUiSlot<{ readonly sessionId?: SessionId }>();
