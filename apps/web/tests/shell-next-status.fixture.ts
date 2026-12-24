import { UiCommandsService } from "@harness/ui-commands";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { appScope } from "./app-scope.ts";
export { prepare } from "./shell-next.fixture.ts";

export function addStatuses() {
  const scope = appScope();
  scope.run(() => {
    for (const [id, priority] of [["High", 100], ["Low", 0]] as const) {
      scope.get(UiCommandsService).useCommand(`shell-next-${id}`, () => {});
      Object.assign(scope.get(UiStatusBarService).useItem({ id: `shell-next-${id}`, alignment: "right", priority }), {
        text: `${id} priority`, command: `shell-next-${id}`, visible: true,
      });
    }
  });
}
