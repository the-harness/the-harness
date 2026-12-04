import type { SessionModelSelection } from "@harness/model-selection/ui";
import { Menu, MenuAction } from "@harness/ui-menu";

export { createChatMenu, UiChatMenuService as UiChatWorkbenchService, type ChatMenuContext } from "@harness/ui-chat";

export function createModelMenu(selection: Pick<SessionModelSelection, "models" | "model">) {
  return new Menu({
    models: () =>
      selection.models.value.map(
        (item) =>
          new MenuAction({
            id: item.id,
            type: "radio",
            label: item.name,
            checked: selection.model.value === item.id,
            run: () => {
              selection.model.value = item.id;
            },
          }),
      ),
  });
}
