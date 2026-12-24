import { OrderedMap, inject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import type { ResolvedViewPanel, ViewPanel, ViewSection, ViewTitleAction } from "@harness/ui-components-view";
import { TabWithSeedSync, UiStorageService } from "@harness/ui-storage";
import {
  computed,
  getCurrentScope,
  markRaw,
  onScopeDispose,
  shallowRef,
  toValue,
  type ComputedRef,
  type ShallowRef,
} from "vue";
import { z } from "zod";

/** Extensible interface: contribute bottom panel or section title bar actions. */
export interface PanelHooks {
  readonly titleActions: HookSlot<string, readonly ViewTitleAction[]>;
}

export class UiPanelService {
  readonly hooks: PanelHooks = {
    titleActions: new HookSlot(),
  };
  readonly views: ComputedRef<readonly string[]>;
  readonly active: ComputedRef<string | undefined>;
  readonly visible: ComputedRef<boolean>;
  readonly revealed: ShallowRef<object | undefined> = shallowRef(undefined);

  private readonly state: {
    views: readonly string[];
    active: string | undefined;
    visible: boolean;
  };
  private readonly panelOwners = new Map<string, object>();
  private readonly registeredPanels = new OrderedMap<string, ViewPanel>();
  private readonly sectionOwners = new Map<string, object>();
  private readonly registeredSections = new OrderedMap<string, ViewSection>();

  constructor() {
    const storage = inject(UiStorageService);
    this.state = storage.use(
      "core:ui-panel",
      {
        views: z.array(z.string()).readonly().default([]),
        active: z.string().optional(),
        visible: z.boolean().default(false),
      },
      new TabWithSeedSync(),
    );
    this.views = computed(() => this.state.views);
    this.active = computed(() => this.state.active);
    this.visible = computed(() => this.state.visible);
  }

  private applyTitleActions<
    T extends { readonly id: string; readonly titleActions?: readonly ViewTitleAction[] },
  >(item: T): T {
    const titleActions = this.hooks.titleActions.run(item.id, () => item.titleActions ?? []);
    if (titleActions.length > 0) {
      return { ...item, titleActions: [...titleActions] };
    }
    return item.titleActions ? { ...item, titleActions: undefined } : item;
  }

  usePanel(panel: ViewPanel): void {
    if (!getCurrentScope()?.active) {
      throw new Error("usePanel() requires an active EffectScope");
    }
    const id = panel.id;
    if (this.registeredPanels.has(id)) {
      throw new Error(`Panel '${id}' is already registered`);
    }
    const owner = {};
    this.panelOwners.set(id, owner);
    onScopeDispose(() => {
      if (this.panelOwners.get(id) !== owner) return;
      this.panelOwners.delete(id);
      this.registeredPanels.delete(id);
      if (!this.registeredPanels.has(id)) {
        this.close(id);
      }
    });
    this.registeredPanels.set(id, markRaw(panel));
  }

  useSection(section: ViewSection): void {
    if (!getCurrentScope()?.active) {
      throw new Error("useSection() requires an active EffectScope");
    }
    const id = section.id;
    if (this.registeredSections.has(id)) {
      throw new Error(`Section '${id}' is already registered`);
    }
    const owner = {};
    this.sectionOwners.set(id, owner);
    onScopeDispose(() => {
      if (this.sectionOwners.get(id) !== owner) return;
      this.sectionOwners.delete(id);
      this.registeredSections.delete(id);
    });
    this.registeredSections.set(id, markRaw(section));
  }

  panels(): ResolvedViewPanel[] {
    return [...this.registeredPanels.values()].map((panel) => {
      const baseActions = toValue(panel.titleActions) ?? [];
      const titleActions = this.hooks.titleActions.run(panel.id, () => baseActions);
      return {
        ...panel,
        title: toValue(panel.title),
        icon: toValue(panel.icon),
        titleActions: titleActions.length > 0 ? [...titleActions] : undefined,
      };
    });
  }

  sections(panelId: string): ViewSection[] {
    return [...this.registeredSections.values()]
      .filter((section) => section.panelId === panelId)
      .map((section) => this.applyTitleActions(section));
  }

  open(id: string): void {
    if (!this.registeredPanels.has(id)) return;
    if (!this.state.views.includes(id)) {
      this.state.views = [...this.state.views, id];
    }
    this.state.active = id;
    this.state.visible = true;
    this.revealed.value = {};
  }

  close(id: string): void {
    const index = this.state.views.indexOf(id);
    if (index === -1) return;
    const nextViews = this.state.views.filter((viewId) => viewId !== id);
    this.state.views = nextViews;
    if (this.state.active === id) {
      this.state.active = nextViews[Math.min(index, nextViews.length - 1)];
    }
  }

  show(): void {
    this.state.visible = true;
    this.revealed.value = {};
  }

  hide(): void {
    this.state.visible = false;
  }

  reset(): void {
    this.state.views = [];
    this.state.active = undefined;
    this.state.visible = false;
  }
}

export { default as BottomPanelPart } from "./BottomPanelPart.vue";
