import { defineSetup, useServices } from "@harness/di";
import { useMarkdownTag } from "@harness/ui-markdown";
import { UiVisualService } from "./service.ts";
import VisualBlockContribution from "./VisualBlockContribution.vue";

export const useVisualWorkbench = defineSetup(() => {
  useServices([UiVisualService]);
  useMarkdownTag("visual", VisualBlockContribution);
});
