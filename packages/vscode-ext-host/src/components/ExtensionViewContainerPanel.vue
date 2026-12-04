<script setup lang="ts">
import { computed, watch } from "vue";
import { IconButton } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { WebviewPanelView } from "@harness/ui-webview";
import { ExtensionHostClientService } from "../client.ts";
import { resolveContributedMenuActions } from "../menus.ts";
import ExtensionTreeViewsPanel from "./ExtensionTreeViewsPanel.vue";
import ExtensionWelcomeView from "./ExtensionWelcomeView.vue";

const props = defineProps<{ containerId: string }>();
const extHost = useService(ExtensionHostClientService);

const container = computed(() =>
  extHost.viewContainers.find((item) => item.id === props.containerId),
);
const visibleViews = computed(
  () =>
    container.value?.views.filter((view) =>
      extHost.evaluateWhen(view.when, { view: view.id }),
    ) ?? [],
);
const treeViewIds = computed(() =>
  visibleViews.value.filter((view) => view.type === "tree").map((view) => view.id),
);
const unmountedTreeViews = computed(() =>
  visibleViews.value.filter((view) => view.type === "tree" && !extHost.treeViews.has(view.id)),
);
const webviewViews = computed(() =>
  visibleViews.value.filter((view) => view.type === "webview"),
);

function viewTitleActions(viewId: string) {
  const { commands, viewTitle } = extHost.menuContributions;
  return resolveContributedMenuActions(
    viewTitle.filter((item) => item.group === "navigation"),
    commands,
    (when) => extHost.evaluateWhen(when, { view: viewId }),
    (command) => void extHost.executeCommand(command),
  );
}

watch(
  visibleViews,
  (views) => {
    if (!views.length) return;
    for (const view of views) {
      extHost.activateView(view.id);
      if (view.type === "webview") void extHost.resolveWebviewView(view.id);
    }
  },
  { immediate: true },
);
</script>

<template>
  <div class="extension-view-container">
    <ExtensionTreeViewsPanel v-if="treeViewIds.length" :view-ids="treeViewIds" />
    <section
      v-for="view in unmountedTreeViews"
      :key="view.id"
      class="extension-unmounted-section"
      :aria-label="view.name"
    >
      <header class="extension-section-header">
        <span>{{ view.name }}</span>
        <span class="extension-section-actions">
          <IconButton
            v-for="action in viewTitleActions(view.id)"
            :key="action.id"
            :icon="action.icon"
            :label="action.title"
            @click="action.run()"
          />
        </span>
      </header>
      <ExtensionWelcomeView :view-id="view.id" />
    </section>
    <section
      v-for="view in webviewViews"
      :key="view.id"
      class="extension-webview-section"
      :aria-label="view.name"
    >
      <header class="extension-section-header">
        <span>{{ view.name }}</span>
        <span class="extension-section-actions">
          <IconButton
            v-for="action in viewTitleActions(view.id)"
            :key="action.id"
            :icon="action.icon"
            :label="action.title"
            @click="action.run()"
          />
        </span>
      </header>
      <div class="extension-webview-body">
        <WebviewPanelView
          v-if="extHost.webviewPanels.has(`wv-${view.id}`)"
          :webview-id="`wv-${view.id}`"
        />
        <ExtensionWelcomeView v-else :view-id="view.id" />
      </div>
    </section>
  </div>
</template>

<style scoped>
.extension-view-container {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: auto;
}

.extension-unmounted-section {
  display: flex;
  flex-direction: column;
}

.extension-webview-section {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 160px;
}

.extension-section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 22px;
  padding: 0 8px;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  color: var(--vscode-sideBarSectionHeader-foreground, #cccccc);
  background: var(--vscode-sideBarSectionHeader-background, transparent);
  border-top: 1px solid var(--vscode-sideBarSectionHeader-border, rgba(128, 128, 128, 0.2));
}

.extension-section-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.extension-webview-body {
  flex: 1;
  min-height: 0;
}
</style>
