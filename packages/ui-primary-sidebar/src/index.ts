import { inject } from "@harness/di";
import type {
  ActivityBarContribution,
  ActivityBarLocation,
  DropPosition,
  ViewPanel,
  ViewSection,
} from "@harness/ui-components-view";
import {
  SidebarCore,
  type SidebarHooks,
  type SidebarSide,
  type UiSidebar,
} from "@harness/ui-sidebar";
import { UiStorageService } from "@harness/ui-storage";
import { computed, type ComputedRef, type Ref, type ShallowRef } from "vue";
import { z } from "zod";

const primaryExtraFields = {
  active: z.string().optional(),
};

export class UiPrimarySidebarService implements UiSidebar {
  private readonly core: SidebarCore<typeof primaryExtraFields>;

  readonly hooks: SidebarHooks;
  readonly active: ComputedRef<string | undefined>;
  readonly visible: ComputedRef<boolean>;
  readonly side: Ref<SidebarSide>;
  readonly activityBarLocation: Ref<ActivityBarLocation>;
  readonly revealed: ShallowRef<object | undefined>;

  constructor() {
    const storage = inject(UiStorageService);
    const legacy = storage.use("core:ui-workbench", {
      sidebarLocation: z.enum(["left", "right"]).default("left"),
    });
    this.core = new SidebarCore({
      storage,
      storageKey: "core:ui-primary-sidebar",
      defaultActivityBarLocation: "side",
      defaultSide: legacy.sidebarLocation,
      extraFields: primaryExtraFields,
      onClose: (id) => this.close(id),
      onPanelDispose: (id) => {
        if (!this.core.hasView(id)) {
          this.close(id);
        }
      },
    });
    this.hooks = this.core.hooks;
    this.visible = this.core.visible;
    this.side = this.core.side;
    this.activityBarLocation = this.core.activityBarLocation;
    this.revealed = this.core.revealed;
    this.active = computed(() => this.core.state.active);
  }

  usePanel(panel: ViewPanel): void {
    this.core.usePanel(panel);
  }

  useActivity(activity: ActivityBarContribution): void {
    this.core.useActivity(activity);
  }

  useSection(section: ViewSection): void {
    this.core.useSection(section);
  }

  panels(): ViewPanel[] {
    return this.core.panels();
  }

  activities(): ActivityBarContribution[] {
    return this.core.activities();
  }

  sections(panelId: string): ViewSection[] {
    return this.core.sections(panelId);
  }

  open(id: string): void {
    if (!this.core.hasView(id)) return;
    this.core.state.active = id;
    this.core.state.visible = true;
    this.core.revealed.value = {};
  }

  close(id: string): void {
    if (this.core.state.active === id) {
      this.core.state.active = undefined;
    }
  }

  show(): void {
    this.core.show();
  }

  hide(): void {
    this.core.hide();
  }

  move(id: string, targetId: string, position: DropPosition): void {
    this.core.move(id, targetId, position);
  }

  reset(): void {
    this.core.state.active = undefined;
    this.core.resetBase();
  }
}

export { default as PrimarySidebarPart } from "./PrimarySidebarPart.vue";
