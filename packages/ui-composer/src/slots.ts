import type { InjectionKey, Ref } from "vue";
import { defineUiSlot } from "@harness/ui-workbench";

export const ChatComposerOverflowKey: InjectionKey<Ref<boolean>> = Symbol("chat-composer-overflow");
export const ChatComposerHeaderSlot = defineUiSlot<{ readonly sessionId?: string }>();
export const ChatComposerAboveInputSlot = defineUiSlot<{ readonly sessionId?: string }>();
export const ChatComposerToolbarLeftSlot = defineUiSlot<{ readonly sessionId?: string }>();
export const ChatComposerToolbarRightSlot = defineUiSlot<{ readonly sessionId?: string }>();
export const ChatComposerFooterSlot = defineUiSlot<{ readonly sessionId?: string }>();
