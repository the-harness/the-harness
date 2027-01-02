import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { defineSetup, inject, optionalInject, useServices } from "@harness/di";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiCommandsService } from "@harness/ui-commands";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { watchEffect } from "vue";
import KimiTowerComposerBadge from "./KimiTowerComposerBadge.vue";
import { UiKimiTowerService } from "./service.ts";

export const useKimiTowerComposerSlot = defineSetup(() => {
  useServices([UiKimiTowerService]);
  ChatComposerToolbarRightSlot.use(KimiTowerComposerBadge);
});

export const useKimiTowerStatusBar = defineSetup(() => {
  const chatManager = optionalInject(UiChatManagerService);
  const sessions = optionalInject(UiSessionManagerService);
  const statusBar = optionalInject(UiStatusBarService);

  if (statusBar && chatManager && sessions) {
    const modeItem = statusBar.useItem({
      id: "kimi-tower.mode",
      alignment: "right",
      priority: 41,
    });

    watchEffect(() => {
      const id = sessions.activeId.value;
      const tower = id ? chatManager.scope(id).getOptional(UiKimiTowerService) : undefined;
      if (!tower || !tower.towerMode.value.active) {
        modeItem.visible = false;
        return;
      }
      modeItem.visible = true;
      modeItem.text = "$(layers) tower";
      modeItem.command = "kimi.toggleTower";
      modeItem.tooltip = tower.towerMode.value.base
        ? `Tower mode active (base: ${tower.towerMode.value.base}) — click to exit`
        : "Tower mode active — click to exit";
    });
  }
});

export const useKimiToggleTowerCommand = defineSetup(() => {
  const chatManager = optionalInject(UiChatManagerService);
  const sessions = optionalInject(UiSessionManagerService);

  inject(UiCommandsService).useCommand(
    "kimi.toggleTower",
    () => {
      const id = sessions?.activeId.value;
      const tower = id ? chatManager?.scope(id).getOptional(UiKimiTowerService) : undefined;
      tower?.toggleMode();
    },
    {
      title: "Kimi: Toggle Tower Mode",
      icon: "i-codicon-layers",
    },
  );
});
