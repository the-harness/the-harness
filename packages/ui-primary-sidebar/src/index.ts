import { Config } from "@harness/config/configuration";
import { UiConfigService } from "@harness/config/ui";
import { optionalInject } from "@harness/di";
import type {
  ActivityBarLocation,
  DropPosition,
  ResolvedViewPanel,
  ViewPanel,
} from "@harness/ui-components-view";
import {
  SidebarCore,
  type SidebarHooks,
  type SidebarSide,
  type UiSidebar,
} from "@harness/ui-sidebar";
import { computed, type ComputedRef, type Ref, type ShallowRef } from "vue";
import { z } from "zod";

export const PrimarySidebarSideField = Config.defineField(
  "harness:ui-primary-sidebar:side",
  z.enum(["left", "right"]).default("left"),
);

export class UiPrimarySidebarService implements UiSidebar {
  private readonly core = new SidebarCore({
    storageKey: "core:ui-primary-sidebar",
    defaultActivityBarLocation: "side",
    defaultSide: "left",
  });

  readonly hooks: SidebarHooks = this.core.hooks;
  readonly active: ComputedRef<string | undefined> = this.core.active;
  readonly visible: ComputedRef<boolean> = this.core.visible;
  readonly views: ComputedRef<readonly string[]> = this.core.views;
  readonly side: Ref<SidebarSide>;
  readonly activityBarLocation: Ref<ActivityBarLocation> = this.core.activityBarLocation;
  readonly revealed: ShallowRef<object | undefined> = this.core.revealed;

  constructor() {
    const config = optionalInject(UiConfigService);
    const configuredSide = config ? config.use(PrimarySidebarSideField) : undefined;
    this.side = configuredSide
      ? computed<SidebarSide>({
          get: () => configuredSide.value,
          set: (next) => {
            configuredSide.value = next;
            this.core.side.value = next;
          },
        })
      : this.core.side;
  }

  usePanel = (panel: ViewPanel): void => this.core.usePanel(panel);
  panels = (): ResolvedViewPanel[] => this.core.panels();
  open = (id: string): void => this.core.open(id);
  close = (id: string): void => this.core.close(id);
  show = (): void => this.core.show();
  hide = (): void => this.core.hide();
  move = (id: string, targetId: string, position: DropPosition): void =>
    this.core.move(id, targetId, position);
  reset = (): void => this.core.reset();
}

export { default as PrimarySidebarPart } from "./PrimarySidebarPart.vue";
