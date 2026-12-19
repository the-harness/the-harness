import { UiTabsService } from "@harness/ui-tabs";
import { appScope } from "./app-scope.ts";

export { install, open, move, panels } from "./dock-audit.fixture.ts";

export function actions() {
  appScope().run(() => appScope().get(UiTabsService).hooks.titleActions.use((_descriptor, next) => [
    ...next(),
    ...Array.from({ length: 16 }, (_, index) => ({
      id: `dock-next-action-${index}`, title: `Editor action ${index + 1}`,
      icon: "i-codicon-play", run() {},
    })),
  ]));
}
