<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Pane. Adaptation: preserve contributed section order with live webview titles and constrained header labels. -->
<script setup lang="ts">
import { computed, reactive, watch } from "vue";
import { IconButton, Notice } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { WebviewPanelView } from "@harness/ui-webview";
import { ExtensionHostClientService } from "../client.ts";
import { resolveContributedMenuActions } from "../menus.ts";
import ExtensionTreeViewsPanel from "./ExtensionTreeViewsPanel.vue";
import ExtensionWelcomeView from "./ExtensionWelcomeView.vue";

const props = defineProps<{ containerId: string }>();
const extHost = useService(ExtensionHostClientService);
const pendingViews = reactive(new Set<string>());
const resolutionErrors = reactive(new Map<string, string>());
const actionErrors = reactive(new Map<string, string>());

async function resolveView(viewId: string) {
  if (pendingViews.has(viewId)) return;
  pendingViews.add(viewId);
  resolutionErrors.delete(viewId);
  try {
    await extHost.resolveWebviewView(viewId);
  } catch (error) {
    resolutionErrors.set(viewId, error instanceof Error ? error.message : String(error));
  } finally {
    pendingViews.delete(viewId);
  }
}

async function runViewCommand(viewId: string, command: string) {
  try {
    await extHost.executeCommand(command);
    actionErrors.delete(viewId);
  } catch (error) {
    actionErrors.set(viewId, error instanceof Error ? error.message : String(error));
  }
}

const container = computed(() =>
  extHost.viewContainers.find((item) => item.id === props.containerId),
);
const visibleViews = computed(
  () =>
    container.value?.views.filter((view) =>
      extHost.evaluateWhen(view.when, { view: view.id }),
    ) ?? [],
);
function viewTitle(view: { id: string; name: string; type: string }) {
  return view.type === "webview"
    ? extHost.webviewPanels.get(`wv-${view.id}`)?.title || view.name
    : view.name;
}

function viewTitleActions(viewId: string) {
  const { commands, viewTitle } = extHost.menuContributions;
  return resolveContributedMenuActions(
    viewTitle.filter((item) => item.group === "navigation"),
    commands,
    (when) => extHost.evaluateWhen(when, { view: viewId }),
    (command) => void runViewCommand(viewId, command),
  );
}

watch(
  visibleViews,
  (views) => {
    if (!views.length) return;
    for (const view of views) {
      extHost.activateView(view.id);
      if (view.type === "webview") void resolveView(view.id);
    }
  },
  { immediate: true },
);
</script>

<template>
  <div class="extension-view-container">
    <template v-for="view in visibleViews" :key="view.id">
      <ExtensionTreeViewsPanel
        v-if="view.type === 'tree' && extHost.treeViews.has(view.id)"
        :view-ids="[view.id]"
      />
      <section
        v-else
        :class="view.type === 'webview' ? 'extension-webview-section' : 'extension-unmounted-section'"
        :aria-label="viewTitle(view)"
      >
        <header class="extension-section-header">
          <span class="extension-section-title" :title="viewTitle(view)">{{ viewTitle(view) }}</span>
          <span class="extension-section-actions">
            <IconButton
              v-for="action in viewTitleActions(view.id)"
              :key="action.id"
              :icon="action.icon"
              :label="action.title"
              :disabled="action.enabled === false"
              @click="action.run()"
            />
          </span>
        </header>
        <Notice v-if="actionErrors.has(view.id)" severity="error">{{ actionErrors.get(view.id) }}</Notice>
        <Notice v-if="resolutionErrors.has(view.id)" severity="error">
          {{ resolutionErrors.get(view.id) }}
          <button type="button" class="extension-view-retry" @click="resolveView(view.id)">Retry opening view</button>
        </Notice>
        <p v-else-if="pendingViews.has(view.id)" role="status" class="extension-view-loading">Opening view…</p>
        <div v-if="view.type === 'webview'" class="extension-webview-body">
          <WebviewPanelView
            v-if="extHost.webviewPanels.has(`wv-${view.id}`)"
            :webview-id="`wv-${view.id}`"
          />
          <ExtensionWelcomeView v-else :view-id="view.id" />
        </div>
        <ExtensionWelcomeView v-else :view-id="view.id" />
      </section>
    </template>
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
  min-width: 0;
}

.extension-webview-section {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 160px;
  min-width: 0;
}

.extension-section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 22px;
  flex-shrink: 0;
  padding: 0 8px;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  color: var(--vscode-sideBarSectionHeader-foreground, #cccccc);
  background: var(--vscode-sideBarSectionHeader-background, transparent);
  border-top: 1px solid var(--vscode-sideBarSectionHeader-border, rgba(128, 128, 128, 0.2));
}

.extension-section-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.extension-section-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.extension-webview-body {
  flex: 1;
  min-height: 0;
}

.extension-view-loading {
  margin: 8px;
  color: var(--muted);
  font-size: 12px;
}

.extension-view-retry {
  display: block;
  margin-top: 6px;
  border: 0;
  background: transparent;
  padding: 0;
  font: inherit;
  color: var(--vscode-textLink-foreground, var(--accent));
  cursor: pointer;
}
</style>
