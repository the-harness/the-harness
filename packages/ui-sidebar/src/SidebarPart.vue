<script setup lang="ts">
import {
  ActivityBar,
  ViewPart,
  type ActivityBarContribution,
  type ActivityBarLocation,
  type DropPosition,
  type ViewPartItem,
} from "@harness/ui-components-view";
import { useTemplateRef } from "vue";

defineProps<{
  views: readonly ViewPartItem[];
  activityBarViews: readonly ActivityBarContribution[];
  visibleViews: ReadonlySet<string>;
  activeId: string | undefined;
  visible: boolean;
  activityBarLocation: ActivityBarLocation;
  partId: string;
  side: "left" | "right";
  tabbed?: boolean;
  tabsAriaLabel?: string;
  inert?: boolean;
}>();

const emit = defineEmits<{
  select: [id: string];
  activate: [id: string, keyboard: boolean];
  reorder: [id: string, targetId: string, position: DropPosition];
  menu: [event: MouseEvent | KeyboardEvent, viewId?: string];
  activityMenu: [event: MouseEvent | KeyboardEvent];
}>();

const dockedActivityBar = useTemplateRef<InstanceType<typeof ActivityBar>>("dockedActivityBar");

function focusActivityBar(id?: string) {
  dockedActivityBar.value?.focus(id);
}

function containsActivityBar(el: Element | null): boolean {
  const root = dockedActivityBar.value?.$el;
  return Boolean(el && root instanceof Element && root.contains(el));
}

defineExpose({ focusActivityBar, containsActivityBar });
</script>

<template>
  <ViewPart
    :views="views"
    :active-id="activeId"
    :visible="visible"
    :part-id="partId"
    :tabbed="tabbed"
    :tabs-aria-label="tabsAriaLabel"
    :inert="inert"
    @select="emit('select', $event)"
    @menu="(event, viewId) => emit('menu', event, viewId)"
  >
    <template v-if="activityBarLocation === 'top'" #header>
      <ActivityBar
        ref="dockedActivityBar"
        position="top"
        :side="side"
        :views="activityBarViews"
        :visible="visibleViews"
        @activate="(id, keyboard) => emit('activate', id, keyboard)"
        @reorder="(id, targetId, position) => emit('reorder', id, targetId, position)"
        @contextmenu="emit('activityMenu', $event)"
        @keydown="emit('activityMenu', $event)"
      />
    </template>
    <template v-if="activityBarLocation === 'bottom'" #footer>
      <ActivityBar
        ref="dockedActivityBar"
        position="bottom"
        :side="side"
        :views="activityBarViews"
        :visible="visibleViews"
        @activate="(id, keyboard) => emit('activate', id, keyboard)"
        @reorder="(id, targetId, position) => emit('reorder', id, targetId, position)"
        @contextmenu="emit('activityMenu', $event)"
        @keydown="emit('activityMenu', $event)"
      />
    </template>
  </ViewPart>
</template>
