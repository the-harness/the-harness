import { UiStatusBarService, type StatusBarItem } from "@harness/ui-status-bar";
import { UiCommandsService } from "@harness/ui-commands";
import { TabDescriptor, UiTabsService } from "@harness/ui-tabs";
import { variant } from "@harness/variants";
import { appScope } from "./app-scope.ts";

@variant("test:shell-audit:button-editor")
class AuditFocusTab extends TabDescriptor {
  get key() { return "audit-focus-editor"; }
  get defaultTitle() { return "Action editor"; }
}

const items = new Map<string, StatusBarItem>();
export function addStatus(options: { id: string; text: string; tooltip?: string; command?: boolean; background?: "warning" | "error" }) {
  const scope = appScope();
  const item = scope.run(() => {
    if (options.command) scope.get(UiCommandsService).useCommand(options.id, () => {});
    return scope.get(UiStatusBarService).useItem({ id: options.id });
  });
  Object.assign(item, options, { visible: true, command: options.command ? options.id : undefined });
  items.set(options.id, item);
}
export function hideStatus(id: string) { items.get(id)!.visible = false; }
export function showWelcome() { appScope().get(UiTabsService).primaryTarget.value = undefined; }
export function primaryTarget() { return appScope().get(UiTabsService).primaryTarget.value; }
export async function openButtonEditor() {
  const { defineComponent, h } = await import("vue");
  const scope = appScope();
  const tabs = scope.get(UiTabsService);
  scope.run(() => tabs.useRenderer({
    descriptor: AuditFocusTab,
    icon: "i-codicon-file",
    component: defineComponent({ setup: () => () => h("button", { "aria-label": "Editor action" }, "Editor action") }),
  }));
  tabs.open(new AuditFocusTab());
}
