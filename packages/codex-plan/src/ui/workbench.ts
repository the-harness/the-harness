import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { defineSetup } from "@harness/di";
import CodexPlanComposerSlot from "./components/CodexPlanComposerSlot.vue";

export const useCodexPlanComposerSlot = defineSetup(() => {
  ChatComposerToolbarRightSlot.use(CodexPlanComposerSlot);
});
