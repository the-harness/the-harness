import { inject } from "@harness/di";
import { ExtensionsPanel, UiWorkbenchService } from "@harness/ui-workbench";

export function useExtensionsWorkbench(): void {
  const workbench = inject(UiWorkbenchService);
  workbench.use({
    id: "harness.extensions",
    panels: [
      {
        id: "extensions",
        title: "Extensions",
        icon: "i-codicon-extensions",
        component: ExtensionsPanel,
        location: "left",
        presentation: "view",
      },
    ],
    commands: [
      {
        id: "show-extensions",
        title: "Show Extensions",
        icon: "i-codicon-extensions",
        run: () => workbench.open("extensions"),
      },
    ],
  });
}
