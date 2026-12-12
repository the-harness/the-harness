import { UiWorkbenchService } from "@harness/ui-workbench";
import { appScope } from "./app-scope.ts";

export { install, open, move, panels } from "./dock-audit.fixture.ts";

export function actions() {
  appScope().run(() => appScope().get(UiWorkbenchService).registerEditorTitleActions(() =>
    Array.from({ length: 16 }, (_, index) => ({
      id: `dock-next-action-${index}`, title: `Editor action ${index + 1}`,
      icon: "i-codicon-play", run() {},
    })),
  ));
}
