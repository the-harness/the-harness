<script setup lang="ts">
import type { ViewPartItem } from "@harness/ui-components-view";
import { useService } from "@harness/ui-di";
import { SidebarPart } from "@harness/ui-sidebar";
import { computed, useTemplateRef } from "vue";
import { UiPrimarySidebarService } from "./index.ts";

defineProps<{
  side: "left" | "right";
  visibleViews: ReadonlySet<string>;
  inert?: boolean;
}>();

const emit = defineEmits<{
  activate: [id: string, keyboard: boolean];
  menu: [event: MouseEvent | KeyboardEvent];
}>();

const primarySidebar = useService(UiPrimarySidebarService);
const sidebarPart = useTemplateRef<InstanceType<typeof SidebarPart>>("sidebarPart");

const activityBarViews = computed(() => primarySidebar.activities());
const views = computed<readonly ViewPartItem[]>(() => {
  const active = primarySidebar.active.value;
  if (!active) return [];
  const panels = primarySidebar.panels();
  return activityBarViews.value
    .filter((entry) => entry.id === active && !("run" in entry) && !("menu" in entry))
    .map((entry) => {
      const panel = panels.find((item) => item.id === active);
      return {
        ...entry,
        component: panel?.component,
        titleActions: panel?.titleActions,
        sections: primarySidebar.sections(entry.id),
      };
    });
});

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
    part-id="left"
    :views="views"
    :activity-bar-views="activityBarViews"
    :visible-views="visibleViews"
    :active-id="primarySidebar.active.value"
    :visible="primarySidebar.visible.value"
    :activity-bar-location="primarySidebar.activityBarLocation.value"
    :side="side"
    :tabbed="true"
    tabs-aria-label="Sidebar views"
    :inert="inert"
    @select="primarySidebar.open($event)"
    @activate="(id, keyboard) => emit('activate', id, keyboard)"
    @reorder="(id, targetId, position) => primarySidebar.move(id, targetId, position)"
    @menu="(event) => emit('menu', event)"
    @activity-menu="(event) => emit('menu', event)"
  />
</template>
