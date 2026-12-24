import { createRootScope } from "@harness/di";
import { UiStorageService } from "@harness/ui-storage";
import { TabDescriptor, UiTabsService } from "@harness/ui-tabs";
import { variant } from "@harness/variants";
import { z } from "zod";
import { DockviewVue, type DockviewApi, type DockviewReadyEvent, type IDockviewPanel } from "dockview-vue";
import { createApp, defineComponent, h, nextTick, onBeforeUnmount, onScopeDispose } from "vue";

@variant("test:workbench:tab-lifetime")
class ExampleTab extends TabDescriptor.withFields({
  name: z.string(),
}) {
  get key() { return this.name; }
  get defaultTitle() { return this.name; }
}

export async function observeTabLifetime() {
  const root = createRootScope();
  root.provideAll([UiStorageService, UiTabsService]);
  await root.ready();
  const tabs = root.get(UiTabsService);
  const first = tabs.open(ExampleTab.create({ name: "First" }), { keepMounted: true });
  const second = tabs.open(ExampleTab.create({ name: "Second" }));
  first.title = "Renamed";
  const sibling = root.createChild();
  let staleRemove: ((panel: IDockviewPanel) => void) | undefined;
  async function mount() {
    const host = document.createElement("div");
    host.style.cssText = "width:800px;height:500px";
    document.body.append(host);
    let api!: DockviewApi;
    let detach!: () => void;
    const View = defineComponent({
      setup() {
        onBeforeUnmount(() => detach());
        return () => h(DockviewVue, {
          style: "width:100%;height:100%",
          onReady(event: DockviewReadyEvent) {
            api = event.api;
            const subscribe = api.onDidRemovePanel.bind(api);
            Object.defineProperty(api, "onDidRemovePanel", {
              value: (callback: (panel: IDockviewPanel) => void) => {
                staleRemove = callback;
                return subscribe(callback);
              },
            });
            detach = tabs.attach(api);
          },
        }, { "panel-extension": () => h("input", { value: "mounted tab" }) });
      },
    });
    const app = createApp(View);
    app.mount(host);
    await nextTick();
    return { api, detach, unmount() { app.unmount(); host.remove(); } };
  }
  const old = await mount();
  const oldPanel = old.api.getPanel(first.tabId)!;
  const retiredRemove = staleRemove!;
  const mounted = oldPanel.api.title === "Renamed" && oldPanel.api.renderer === "always";
  old.unmount();
  const survivedUnmount = tabs.tabs.size === 2 && !first.scope.isDisposed && tabs.groups.value.length === 0;
  const current = await mount();
  old.detach();
  retiredRemove(oldPanel);
  await nextTick();
  first.title = "Current title";
  const restored = current.api.panels.length === 2 && current.api.getPanel(first.tabId)?.api.title === "Current title";
  const retiredIgnored = tabs.tabs.size === 2 && !first.scope.isDisposed && tabs.groups.value.length > 0;
  current.unmount();
  let secondDisposed = false;
  first.scope.run(() => onScopeDispose(() => { throw new Error("tab cleanup failed"); }));
  second.scope.run(() => onScopeDispose(() => { secondDisposed = true; }));
  let replacementError = false;
  class ReplacementTabs extends UiTabsService {}
  try { root.provide(UiTabsService, ReplacementTabs); } catch { replacementError = true; }
  await root.ready();
  const replacement = root.get(UiTabsService);
  const fresh = replacement.open(ExampleTab.create({ name: "Fresh" }));
  const replaced = replacement !== tabs && fresh.tabId === first.tabId && fresh.scope !== first.scope;
  const retiredScopes = first.scope.isDisposed && second.scope.isDisposed && secondDisposed && tabs.tabs.size === 0;
  const siblingAlive = !sibling.isDisposed;
  root.dispose();
  return { mounted, survivedUnmount, restored, retiredIgnored, replacementError, replaced, retiredScopes, siblingAlive };
}
