import { UiCommandsService } from "@harness/ui-commands";
import { UiStatusBarService, type StatusBarItem } from "@harness/ui-status-bar";
import { appScope } from "./app-scope.ts";

const items = new Map<string, StatusBarItem>();
export function addStatus(options: Partial<StatusBarItem> & { id: string; fails?: boolean }) {
  const scope = appScope();
  const item = scope.run(() => {
    if (options.command) scope.get(UiCommandsService).useCommand(options.command, async () => {
      if (options.fails) throw new Error("Status action could not finish");
    });
    return scope.get(UiStatusBarService).useItem({
      id: options.id, alignment: options.alignment, priority: options.priority,
    });
  });
  Object.assign(item, options, { visible: true });
  items.set(item.id, item);
}
export function updateStatus(options: { id: string } & Partial<StatusBarItem>) {
  Object.assign(items.get(options.id)!, options);
}

export async function addLinkStatus() {
  const [{ defineComponent, h }, { StatusBarSlot }] = await Promise.all([
    import("vue"), import("@harness/ui-status-bar"),
  ]);
  appScope().run(() => StatusBarSlot.use(defineComponent({
    render: () => h("a", { href: "#status-help", class: "statusbar-item", "aria-label": "Status help" }, "Status help"),
  })));
}
