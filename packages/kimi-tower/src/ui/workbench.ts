import { inject, useServices } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { ChatComposerToolbarRightSlot } from "@harness/ui-composer";
import KimiTowerComposerBadge from "./KimiTowerComposerBadge.vue";
import { UiKimiTowerService } from "./service.ts";

export function useKimiTowerWorkbench(): void {
  useServices([UiKimiTowerService]);
  const uiTower = inject(UiKimiTowerService);
  const commands = inject(UiCommandsService);

  ChatComposerToolbarRightSlot.use(KimiTowerComposerBadge);

  commands.useCommand(
    "kimi.toggleTower",
    () => {
      const s = uiTower.currentSession.value;
      if (!s) return;
      void s.setTowerMode(!s.towerMode.value.active);
    },
    {
      title: "Kimi: Toggle Tower Mode",
      icon: "i-codicon-layers",
    },
  );
}
