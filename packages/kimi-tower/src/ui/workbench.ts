import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { defineSetup, inject, optionalInject, useServices } from "@harness/di";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiCommandsService } from "@harness/ui-commands";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { watchEffect } from "vue";
import KimiTowerComposerBadge from "./KimiTowerComposerBadge.vue";
import { UiKimiTowerService } from "./service.ts";

const registeredChatManagers = new WeakSet<UiChatManagerService>();

function ensureTowerChatService(chatManager: UiChatManagerService | undefined): void {
  if (!chatManager || registeredChatManagers.has(chatManager)) return;
  registeredChatManagers.add(chatManager);
  chatManager.hooks.setupChat.use((_, next) => {
    useServices([UiKimiTowerService]);
    next();
  });
}

export const useKimiTowerComposerSlot = defineSetup(() => {
  ChatComposerToolbarRightSlot.use(KimiTowerComposerBadge);
  const chatManager = optionalInject(UiChatManagerService);
  const sessions = optionalInject(UiSessionManagerService);
  const statusBar = optionalInject(UiStatusBarService);

  ensureTowerChatService(chatManager);

  if (statusBar && chatManager && sessions) {
    const modeItem = statusBar.useItem({
      id: "kimi-tower.mode",
      alignment: "right",
      priority: 41,
    });

    watchEffect(() => {
      const id = sessions.current.value?.id;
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
  ensureTowerChatService(chatManager);

  inject(UiCommandsService).useCommand(
    "kimi.toggleTower",
    () => {
      const id = sessions?.current.value?.id;
      const tower = id ? chatManager?.scope(id).getOptional(UiKimiTowerService) : undefined;
      tower?.toggleMode();
    },
    {
      title: "Kimi: Toggle Tower Mode",
      icon: "i-codicon-layers",
    },
  );
});
