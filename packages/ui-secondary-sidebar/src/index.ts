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

const secondaryExtraFields = {
  views: z.array(z.string()).readonly().default([]),
};

export class UiSecondarySidebarService implements UiSidebar {
  private readonly core: SidebarCore<typeof secondaryExtraFields>;

  readonly hooks: SidebarHooks;
  readonly views: ComputedRef<readonly string[]>;
  readonly active: ComputedRef<string | undefined>;
  readonly visible: ComputedRef<boolean>;
  readonly side: Ref<SidebarSide>;
  readonly activityBarLocation: Ref<ActivityBarLocation>;
  readonly revealed: ShallowRef<object | undefined>;

  constructor() {
    this.core = new SidebarCore({
      storage: inject(UiStorageService),
      storageKey: "core:ui-secondary-sidebar",
      defaultActivityBarLocation: "top",
      defaultSide: "right",
      extraFields: secondaryExtraFields,
      onClose: (id) => this.close(id),
    });
    this.hooks = this.core.hooks;
    this.visible = this.core.visible;
    this.side = this.core.side;
    this.activityBarLocation = this.core.activityBarLocation;
    this.revealed = this.core.revealed;
    this.views = computed(() => this.core.state.views);
    this.active = computed(() => {
      const available = new Set(this.core.registeredPanels.keys());
      return this.core.state.views.find((id) => available.has(id));
    });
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
    if (!this.core.registeredPanels.has(id)) return;
    this.core.state.views = [id, ...this.core.state.views.filter((v) => v !== id)];
    this.core.state.visible = true;
    this.core.revealed.value = {};
  }

  close(id: string): void {
    if (!this.core.state.views.includes(id)) return;
    this.core.state.views = this.core.state.views.filter((v) => v !== id);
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
    this.core.state.views = [];
    this.core.resetBase();
  }
}

export { default as SecondarySidebarPart } from "./SecondarySidebarPart.vue";
