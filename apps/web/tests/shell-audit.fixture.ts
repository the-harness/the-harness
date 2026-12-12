import { UiStatusBarService, type StatusBarItem } from "@harness/ui-status-bar";
import { UiCommandsService } from "@harness/ui-commands";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { appScope } from "./app-scope.ts";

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
export function showWelcome() { appScope().get(UiWorkbenchService).clearPrimary(); }
export function primaryTarget() { return appScope().get(UiWorkbenchService).primaryTarget.value; }
export async function openButtonEditor() {
  const { defineComponent, h } = await import("vue");
  const scope = appScope();
  const workbench = scope.get(UiWorkbenchService);
  scope.run(() => workbench.use({ id: "audit-focus-editor", panels: [{
    id: "audit-focus-editor", title: "Action editor", icon: "i-codicon-file", location: "within", presentation: "editor",
    component: defineComponent({ setup: () => () => h("button", {"aria-label":"Editor action"}, "Editor action") }),
  }] }));
  workbench.open("audit-focus-editor");
}
