import type { SessionId } from "@harness/session-manager/types";
import type { InjectionKey, Ref } from "vue";
import { defineUiSlot } from "@harness/ui-workbench";

export const ChatComposerOverflowKey: InjectionKey<Ref<boolean>> = Symbol("chat-composer-overflow");
export const ChatComposerHeaderSlot = defineUiSlot<{ readonly sessionId?: SessionId }>();
export const ChatComposerAboveInputSlot = defineUiSlot<{ readonly sessionId?: SessionId }>();
export const ChatComposerToolbarLeftSlot = defineUiSlot<{ readonly sessionId?: SessionId }>();
export const ChatComposerToolbarRightSlot = defineUiSlot<{ readonly sessionId?: SessionId }>();
export const ChatComposerFooterSlot = defineUiSlot<{ readonly sessionId?: SessionId }>();
