import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { defineSetup, inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import KimiTowerComposerBadge from "./KimiTowerComposerBadge.vue";
import { UiKimiTowerService } from "./service.ts";

export const useKimiTowerComposerSlot = defineSetup(() => {
  ChatComposerToolbarRightSlot.use(KimiTowerComposerBadge);
});

export const useKimiToggleTowerCommand = defineSetup(() => {
  const uiTower = inject(UiKimiTowerService);
  inject(UiCommandsService).useCommand("kimi.toggleTower", () => uiTower.toggleMode(), {
    title: "Kimi: Toggle Tower Mode",
    icon: "i-codicon-layers",
  });
});
