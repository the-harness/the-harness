import {
  UiWorkbenchService,
  type PanelDefinition,
  type WorkbenchExtension,
} from "@harness/ui-workbench";
import { watch } from "vue";
import { appScope } from "./app-scope.ts";

function panel(id: string, title: string, content: string): PanelDefinition {
  return { id, title, icon: "i-codicon-eye", location: "within", component: () => content };
}

export function openContributedPanels() {
  const root = appScope();
  const workbench = root.get(UiWorkbenchService);
  const owner = root.createChild();
  const original = owner.createChild();
  const intermediate = owner.createChild();
  const latest = owner.createChild();
  const id = "live-contribution-fixture";
  const stable = panel("live-stable", "Stable panel", "Stable from original");
  const revived = panel("live-revived", "Revived panel", "Revived from original");
  const retired = panel("live-retired", "Retired panel", "Retired from original");
  const retiredView: PanelDefinition = {
    id: "live-retired-view",
    title: "Retired view",
    icon: "i-codicon-eye",
    presentation: "view",
    location: "below",
    component: () => "Retired view from original",
  };
  const transient: WorkbenchExtension = { id, panels: [stable] };

  original.run(() => workbench.use({ id, panels: [stable, revived, retired, retiredView] }));
  for (const { id } of [stable, revived, retired, retiredView]) workbench.open(id);
  owner.run(() => {
    watch(
      () => workbench.extensions.get(id),
      (extension) => {
        if (extension !== transient) return;
        latest.run(() =>
          workbench.use({
            id,
            panels: [
              panel(stable.id, stable.title, "Stable from replacement"),
              panel(revived.id, revived.title, "Revived from replacement"),
            ],
          }),
        );
      },
      { flush: "sync" },
    );
  });

  return {
    replace() {
      intermediate.run(() => workbench.use(transient));
      original.dispose();
      intermediate.dispose();
    },
    restoreRetiredPanel() {
      latest.dispose();
      const restored = owner.createChild();
      restored.run(() =>
        workbench.use({
          id,
          panels: [panel(retired.id, retired.title, "Retired from restored contribution")],
        }),
      );
      workbench.open(retired.id);
    },
    dispose() {
      owner.dispose();
    },
  };
}

export function openTemporaryView() {
  const root = appScope();
  const workbench = root.get(UiWorkbenchService);
  let owner = root.createChild();
  const id = "temporary-contributed-view";
  const register = () => owner.run(() => workbench.use({
    id: "temporary-view-contributor",
    panels: [{
      id,
      title: "Temporary output",
      icon: "i-codicon-output",
      presentation: "view",
      location: "below",
      component: () => "Temporary output content",
    }],
  }));
  register();
  workbench.open(id);
  return {
    remove() { owner.dispose(); },
    registerAgain() { owner = root.createChild(); register(); },
    state() { return [...workbench.parts.below.views]; },
    dispose() { owner.dispose(); },
  };
}
