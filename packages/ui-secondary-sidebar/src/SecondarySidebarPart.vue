<script setup lang="ts">
import type { ViewPartItem } from "@harness/ui-components-view";
import { useService } from "@harness/ui-di";
import { SidebarPart } from "@harness/ui-sidebar";
import { computed, useTemplateRef } from "vue";
import { UiSecondarySidebarService } from "./index.ts";

defineProps<{
  side: "left" | "right";
  visibleViews: ReadonlySet<string>;
  inert?: boolean;
}>();

const emit = defineEmits<{
  activate: [id: string, keyboard: boolean];
  menu: [event: MouseEvent | KeyboardEvent, viewId?: string];
  activityMenu: [event: MouseEvent | KeyboardEvent];
}>();

const secondarySidebar = useService(UiSecondarySidebarService);
const sidebarPart = useTemplateRef<InstanceType<typeof SidebarPart>>("sidebarPart");

const activityBarViews = computed(() => secondarySidebar.panels());
const views = computed<readonly ViewPartItem[]>(() =>
  secondarySidebar.views.value.flatMap((id) =>
    activityBarViews.value
      .filter((view) => view.id === id)
      .map((view) => ({ ...view, sections: secondarySidebar.sections(view.id) })),
  ),
);

function focusActivityBar(id?: string) {
  sidebarPart.value?.focusActivityBar(id);
}

function containsActivityBar(el: Element | null): boolean {
  return sidebarPart.value?.containsActivityBar(el) ?? false;
}

defineExpose({ focusActivityBar, containsActivityBar });
</script>

<template>
  <SidebarPart
    ref="sidebarPart"
    part-id="right"
    :views="views"
    :activity-bar-views="activityBarViews"
    :visible-views="visibleViews"
    :active-id="secondarySidebar.active.value"
    :visible="secondarySidebar.visible.value"
    :activity-bar-location="secondarySidebar.activityBarLocation.value"
    :side="side"
    :tabbed="false"
    :inert="inert"
    @select="secondarySidebar.open($event)"
    @activate="(id, keyboard) => emit('activate', id, keyboard)"
    @reorder="(id, targetId, position) => secondarySidebar.move(id, targetId, position)"
    @menu="(event, viewId) => emit('menu', event, viewId)"
    @activity-menu="(event) => emit('activityMenu', event)"
  />
</template>
