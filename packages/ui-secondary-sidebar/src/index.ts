import { createDescriptor, type Descriptor } from "@harness/di";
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
import type { ComputedRef, Ref, ShallowRef } from "vue";

export class UiSecondarySidebarService implements UiSidebar {
  private readonly core: SidebarCore;

  readonly hooks: SidebarHooks;
  readonly views: ComputedRef<readonly string[]>;
  readonly active: ComputedRef<string | undefined>;
  readonly visible: ComputedRef<boolean>;
  readonly side: Ref<SidebarSide>;
  readonly activityBarLocation: Ref<ActivityBarLocation>;
  readonly revealed: ShallowRef<object | undefined>;

  constructor(parent?: UiSecondarySidebarService) {
    this.core = parent
      ? parent.core.createChild()
      : new SidebarCore({
          storageKey: "core:ui-secondary-sidebar",
          defaultActivityBarLocation: "top",
          defaultSide: "right",
        });
    this.hooks = this.core.hooks;
    this.views = this.core.views;
    this.active = this.core.active;
    this.visible = this.core.visible;
    this.side = this.core.side;
    this.activityBarLocation = this.core.activityBarLocation;
    this.revealed = this.core.revealed;
  }

  childScope = (): Descriptor<UiSecondarySidebarService> =>
    createDescriptor(ChildSecondarySidebarService, this);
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

class ChildSecondarySidebarService extends UiSecondarySidebarService {
  constructor(parent: UiSecondarySidebarService) {
    super(parent);
  }
}

export { default as SecondarySidebarPart } from "./SecondarySidebarPart.vue";
