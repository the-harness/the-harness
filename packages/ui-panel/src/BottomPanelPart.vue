<script setup lang="ts">
import { ViewPart, type ViewPartItem } from "@harness/ui-components-view";
import { useService } from "@harness/ui-di";
import { computed } from "vue";
import { UiPanelService } from "./index.ts";

defineProps<{
  inert?: boolean;
}>();

const emit = defineEmits<{
  menu: [event: MouseEvent | KeyboardEvent, viewId: string];
}>();

const bottomPanel = useService(UiPanelService);

const views = computed<readonly ViewPartItem[]>(() => {
  const panels = bottomPanel.panels();
  return bottomPanel.views.value.flatMap((id) =>
    panels
      .filter((view) => view.id === id)
      .map((view) => ({ ...view, sections: bottomPanel.sections(view.id) })),
  );
});
</script>

<template>
  <ViewPart
    part-id="below"
    :views="views"
    :active-id="bottomPanel.active.value"
    :visible="bottomPanel.visible.value"
    :tabbed="views.length > 1"
    tabs-aria-label="Panel views"
    :inert="inert"
    @select="bottomPanel.open($event)"
    @menu="(event, viewId) => emit('menu', event, viewId)"
  />
</template>
