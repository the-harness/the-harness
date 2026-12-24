import type { ViewPanel } from "@harness/ui-components-view";
import { UiPanelService } from "@harness/ui-panel";
import { watch } from "vue";
import { appScope } from "./app-scope.ts";

function panel(id: string, title: string, content: string): ViewPanel {
  return {
    id,
    title,
    icon: "i-codicon-eye",
    component: () => content,
  };
}

export function openContributedPanels() {
  const root = appScope();
  const bottomPanel = root.get(UiPanelService);
  const owner = root.createChild();
  const original = owner.createChild();
  const intermediate = owner.createChild();
  const latest = owner.createChild();
  const stable = panel("live-stable", "Stable panel", "Stable from original");
  const revived = panel("live-revived", "Revived panel", "Revived from original");
  const retired = panel("live-retired", "Retired panel", "Retired from original");
  const retiredView = panel("live-retired-view", "Retired view", "Retired view from original");
  const transient = panel(stable.id, stable.title, "Stable from intermediate");

  bottomPanel.open("terminal");
  original.run(() => {
    for (const entry of [stable, revived, retired, retiredView]) bottomPanel.usePanel(entry);
  });
  for (const { id } of [retiredView, stable, revived, retired]) bottomPanel.open(id);
  owner.run(() => {
    watch(
      () => bottomPanel.panels().find((entry) => entry.id === stable.id),
      (current) => {
        if (current !== transient) return;
        latest.run(() => {
          bottomPanel.usePanel(panel(stable.id, stable.title, "Stable from replacement"));
          bottomPanel.usePanel(panel(revived.id, revived.title, "Revived from replacement"));
        });
      },
      { flush: "sync" },
    );
  });

  return {
    replace() {
      intermediate.run(() => bottomPanel.usePanel(transient));
      original.dispose();
      intermediate.dispose();
    },
    restoreRetiredPanel() {
      latest.dispose();
      const restored = owner.createChild();
      restored.run(() =>
        bottomPanel.usePanel(panel(retired.id, retired.title, "Retired from restored contribution")),
      );
      bottomPanel.open(retired.id);
    },
    dispose() {
      owner.dispose();
      bottomPanel.close("terminal");
      bottomPanel.hide();
    },
  };
}

export function openTemporaryView() {
  const root = appScope();
  const bottomPanel = root.get(UiPanelService);
  let owner = root.createChild();
  const id = "temporary-contributed-view";
  const register = () =>
    owner.run(() =>
      bottomPanel.usePanel({
        id,
        title: "Temporary output",
        icon: "i-codicon-output",
        component: () => "Temporary output content",
      }),
    );
  register();
  bottomPanel.open(id);
  return {
    remove() {
      owner.dispose();
    },
    registerAgain() {
      owner = root.createChild();
      register();
    },
    state() {
      return [...bottomPanel.views.value];
    },
    dispose() {
      owner.dispose();
    },
  };
}
