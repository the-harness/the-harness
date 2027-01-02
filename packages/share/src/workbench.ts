// @unocss-include
import { brand } from "@harness/brand";
import { defineSetup, inject } from "@harness/di";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiCommandsService } from "@harness/ui-commands";
import { MenuAction } from "@harness/ui-menu";
import { UiSettingsService } from "@harness/ui-settings";
import { effectScope, onScopeDispose, watch } from "reactivity";
import SharedLinksSettingsPanel from "./ui/SharedLinksSettingsPanel.vue";
import { UiShareService } from "./ui.ts";

export const useShareWorkbench = defineSetup(() => {
  const shares = inject(UiShareService);
  const sessions = inject(UiSessionManagerService);
  const settings = inject(UiSettingsService);
  const commands = inject(UiCommandsService);

  sessions.menu.groups.actions.use((context, next) => {
    const items = next();
    const node = context.node;
    if (!shares.canManage.value || !node || node.id.startsWith("workspace:")) {
      return items;
    }
    return [
      ...items,
      MenuAction.create({
        id: "share-conversation",
        label: "Share conversation…",
        icon: "i-codicon-link",
        run: () => {
          shares.openDialog({
            sessionId: brand<SessionId>(node.id),
            label: node.label,
          });
        },
      }),
    ];
  });

  let childScope: ReturnType<typeof effectScope> | undefined;
  const stop = watch(
    () => shares.canManage.value,
    (allowed) => {
      if (allowed && !childScope) {
        childScope = effectScope();
        childScope.run(() => {
          settings.use({
            id: "shared-links",
            label: "Shared Links",
            display: "exclusive",
            search: false,
            component: SharedLinksSettingsPanel,
          });
          commands.useCommand(
            "show-shared-links",
            () => settings.open("shared-links"),
            {
              title: "Show Shared Links",
              icon: "i-codicon-link",
            },
          );
        });
      } else if (!allowed && childScope) {
        childScope.stop();
        childScope = undefined;
      }
    },
    { immediate: true },
  );
  onScopeDispose(() => {
    stop();
    childScope?.stop();
    childScope = undefined;
  });
});
