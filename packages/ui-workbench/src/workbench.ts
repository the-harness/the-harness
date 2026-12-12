import { Scope, inject, optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { UiKeybindingsService, type KeybindingHandle } from "@harness/ui-keybindings";
import type { ResolvedMenuGroup } from "@harness/ui-menu";
import { CrossTabSync, UiStorageService } from "@harness/ui-storage";
import type { DockviewApi } from "dockview-vue";
import {
  computed,
  defineComponent,
  getCurrentScope,
  h,
  markRaw,
  onScopeDispose,
  reactive,
  ref,
  shallowReactive,
  shallowReadonly,
  shallowRef,
  toRaw,
  toRef,
  watchSyncEffect,
  type Component,
  type ComputedRef,
  type InjectionKey,
  type Ref,
  type ShallowRef,
} from "vue";
import { z } from "zod";
import { SecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { UiTabsService, type TabDescriptor, type WorkbenchAction } from "@harness/ui-tabs";
import { createActivityBarMenu, createCodeMenu, createManageMenu, createWorkbenchMenu } from "./menus.ts";

export const WorkbenchPanelVisibility: InjectionKey<Readonly<Ref<boolean>>> =
  Symbol("WorkbenchPanelVisibility");

export type { WorkbenchMenuTarget, WorkbenchMenuContext, CodeMenuContext, ManageMenuContext } from "./menus.ts";

export interface PanelDefinition {
  id: string;
  title: string;
  icon: string;
  component: Component;
  location: "left" | "right" | "below" | "within";
  presentation?: "editor" | "view";
  primary?: boolean;
  titleActions?: PanelTitleAction[];
}

export type PanelTitleAction = (WorkbenchAction & {
  buttonRef?: (button: HTMLButtonElement | null) => void;
}) | {
  id: string;
  title: string;
  icon: string;
  menu: () => readonly ResolvedMenuGroup[];
};

export type { WorkbenchAction };

export const PRIMARY_PANEL_ID = "primary";

export interface PrimaryViewTarget {
  readonly kind: string;
  readonly id?: string;
}

export interface PrimaryViewMatch {
  readonly title: string;
  readonly icon: string;
  readonly component: Component;
  readonly props?: Record<string, unknown>;
  readonly titleActions?: readonly PanelTitleAction[];
}

export interface PrimaryViewContribution {
  readonly id: string;
  readonly priority: number;
  resolve(target: PrimaryViewTarget | undefined): PrimaryViewMatch | undefined;
}

export interface WorkbenchExtension {
  id: string;
  panels?: PanelDefinition[];
}

export type ViewPartId = "left" | "right" | "below";

export interface ViewPartState {
  readonly views: readonly string[];
  readonly active: string | undefined;
  readonly visible: boolean;
}

export function viewPartOf(panel: PanelDefinition | undefined): ViewPartId | undefined {
  if (panel?.presentation !== "view") return undefined;
  return panel.location === "within" ? "right" : panel.location;
}

export interface UiWorkbenchHooks {
  readonly panelTitleActions: HookSlot<string, readonly PanelTitleAction[]>;
}

export interface WorkbenchShortcuts {
  readonly openSettings: KeybindingHandle;
  readonly openKeybindings: KeybindingHandle;
  readonly commandPalette: KeybindingHandle;
  readonly toggleSidebar: KeybindingHandle;
  readonly toggleBottomPanel: KeybindingHandle;
}

export class UiWorkbenchService {
  readonly hooks: UiWorkbenchHooks = {
    panelTitleActions: new HookSlot(),
  };
  readonly shortcuts: WorkbenchShortcuts | undefined = optionalInject(UiKeybindingsService)?.use(
    "workbench",
    {
      openSettings: { label: "Open Settings", key: "mod+," },
      commandPalette: { label: "Open Command Center", key: "F1" },
      openKeybindings: { label: "Open Keyboard Shortcuts", key: "mod+k mod+s" },
      toggleSidebar: { label: "Toggle Primary Sidebar", key: "mod+b" },
      toggleBottomPanel: { label: "Toggle Bottom Panel", key: "mod+`" },
    },
    { category: "Workbench" },
  );
  readonly activityBarMenu = createActivityBarMenu(this);
  readonly codeMenu = createCodeMenu();
  readonly manageMenu = createManageMenu(this.shortcuts);
  readonly menu = createWorkbenchMenu(this, this.activityBarMenu);
  private readonly extensionOwners = new Map<string, object>();
  private readonly registeredExtensions = shallowReactive(new Map<string, WorkbenchExtension>());
  readonly extensions: ReadonlyMap<string, WorkbenchExtension> = shallowReadonly(
    this.registeredExtensions,
  );
  readonly themePreference: Ref<"system" | "dark" | "light">;
  readonly theme: ComputedRef<"dark" | "light">;
  readonly sidebarLocation: Ref<"left" | "right">;
  readonly activityBarLocation: Ref<"default" | "top" | "bottom" | "hidden">;
  readonly parts: { readonly [P in ViewPartId]: ViewPartState };
  readonly revealedPart = shallowRef<{ readonly part: ViewPartId }>();
  readonly primaryTarget: ShallowRef<PrimaryViewTarget | undefined> = shallowRef(undefined);
  readonly primaryView: ComputedRef<PrimaryViewMatch | undefined>;

  private readonly primaryContributions = shallowReactive(
    new Map<string, PrimaryViewContribution>(),
  );
  private readonly tabsService = inject(UiTabsService);
  private readonly fallbackSecondary: SecondarySidebarService;
  private readonly secondarySource = shallowRef<() => SecondarySidebarService>();
  private readonly themeKindOverride = ref<"dark" | "light">();
  private readonly partState: { left: ViewPartState; below: ViewPartState };
  private dock: DockviewApi | undefined;

  constructor() {
    const storage = inject(UiStorageService);
    this.fallbackSecondary = new SecondarySidebarService();
    const prefs = createWorkbenchPreferences(storage);
    const systemTheme = useSystemTheme();
    this.themePreference = prefs.theme;
    this.theme = computed(
      () =>
        this.themeKindOverride.value ??
        (prefs.theme.value === "system" ? systemTheme.value : prefs.theme.value),
    );
    this.sidebarLocation = prefs.sidebarLocation;
    this.activityBarLocation = prefs.activityBarLocation;
    this.partState = storage.use("core:ui-workbench:parts", {
      left: partSchema.default(emptyPart),
      below: partSchema.default(emptyPart),
    }) as { left: ViewPartState; below: ViewPartState };
    const getPart = (part: ViewPartId) => this.getPart(part);
    this.parts = reactive({
      get left() {
        return getPart("left");
      },
      get right() {
        return getPart("right");
      },
      get below() {
        return getPart("below");
      },
    });

    this.primaryView = computed(() => {
      const target = this.primaryTarget.value;
      const ordered = [...this.primaryContributions.values()].sort(
        (a, b) => b.priority - a.priority,
      );
      for (const contribution of ordered) {
        const match = contribution.resolve(target);
        if (match) return match;
      }
      return undefined;
    });

    const primaryView = this.primaryView;
    const primaryComponent = markRaw(
      defineComponent({
        name: "PrimaryViewPanel",
        setup: () => () => {
          const active = primaryView.value;
          return active ? h(active.component, active.props) : null;
        },
      }),
    );

    const primaryPanel: PanelDefinition = reactive({
      id: PRIMARY_PANEL_ID,
      title: "Welcome",
      icon: "i-codicon-sparkle",
      component: primaryComponent,
      location: "within",
      primary: true,
      titleActions: [] as PanelTitleAction[],
    });
    this.use({ id: "harness.primary", panels: [primaryPanel] });
    watchSyncEffect(() => {
      const match = this.primaryView.value;
      primaryPanel.title = match?.title ?? "Welcome";
      primaryPanel.icon = match?.icon ?? "i-codicon-sparkle";
      primaryPanel.titleActions = match?.titleActions ? [...match.titleActions] : [];
    });
  }

  usePrimary(contribution: PrimaryViewContribution): void {
    if (!getCurrentScope()?.active) {
      throw new Error("UiWorkbenchService.usePrimary() requires an active EffectScope");
    }
    const raw = markRaw(contribution);
    this.primaryContributions.set(contribution.id, raw);
    onScopeDispose(() => {
      if (this.primaryContributions.get(contribution.id) === raw) {
        this.primaryContributions.delete(contribution.id);
      }
    });
  }

  openPrimary(kind: string, id?: string): void {
    this.primaryTarget.value = { kind, id };
    this.open(PRIMARY_PANEL_ID);
  }

  clearPrimary(): void {
    this.primaryTarget.value = undefined;
  }

  private get secondary(): SecondarySidebarService {
    return this.secondarySource.value?.() ?? this.fallbackSecondary;
  }

  registerSecondarySource(source: () => SecondarySidebarService): void {
    this.secondarySource.value = source;
    onScopeDispose(() => {
      if (this.secondarySource.value === source) this.secondarySource.value = undefined;
    });
  }

  private getPart(part: ViewPartId): ViewPartState {
    if (part === "right") return this.secondary.state.value;
    return this.partState[part];
  }

  setThemeKind(kind: "dark" | "light" | undefined): void {
    this.themeKindOverride.value = kind;
  }

  use(extension: WorkbenchExtension): void {
    if (!getCurrentScope()?.active) throw new Error("use() requires an active EffectScope");
    const id = extension.id;
    const registration = {};
    const registry = toRaw(this.registeredExtensions);
    const previous = registry.get(extension.id);
    const raw = markRaw(extension);
    this.extensionOwners.set(id, registration);
    onScopeDispose(() => {
      if (this.extensionOwners.get(id) !== registration) return;
      this.extensionOwners.delete(id);
      this.registeredExtensions.delete(id);
      for (const panel of extension.panels ?? []) {
        if (!viewPartOf(panel) && !this.isPanelDeclared(panel.id)) this.closePanel(panel);
      }
    });
    this.registeredExtensions.set(id, raw);
    for (const panel of previous?.panels ?? []) {
      if (!this.isPanelDeclared(panel.id)) this.closePanel(panel);
    }
  }

  panels(): PanelDefinition[] {
    return [...this.extensions.values()].flatMap((item) =>
      (item.panels ?? []).map((panel) => {
        const titleActions = this.hooks.panelTitleActions.run(
          panel.id,
          () => panel.titleActions ?? [],
        );
        return titleActions.length > 0 ? { ...panel, titleActions: [...titleActions] } : panel;
      }),
    );
  }

  open(id: string): void {
    const definition = this.panels().find((item) => item.id === id);
    const part = viewPartOf(definition);
    if (part) {
      if (part === "right") {
        this.secondary.open(id);
      } else {
        const { views } = this.partState[part];
        this.partState[part] = {
          views: part === "left" ? [id] : views.includes(id) ? views : [...views, id],
          active: id,
          visible: true,
        };
      }
      this.revealedPart.value = { part };
      return;
    }
    const dock = this.dock;
    if (!dock) return;
    if (definition?.primary) {
      this.tabsService.primaryPanelId.value = definition.id;
    }
    if (!dock.getPanel(id)) {
      if (!definition) return;
      const primaryGroup = definition.primary ? dock.groups[0] : undefined;
      const referenceId = definition.primary
        ? primaryGroup?.id
        : (this.tabsService.primaryGroupId.value ?? dock.activeGroup?.id);
      dock.addPanel({
        id,
        title: definition.title,
        component: "extension",
        params: { panelId: id },
        position: referenceId
          ? {
              referenceGroup: referenceId,
              direction: "within",
              index: definition.primary ? 0 : undefined,
            }
          : undefined,
        minimumWidth: definition.primary ? 300 : 200,
        minimumHeight: 90,
      });
    }
    this.tabsService.reveal(id);
  }

  close(id: string): void {
    if (this.tabsService.primaryPanelId.value === id) return;
    const definition = this.panels().find((item) => item.id === id);
    if (definition) {
      this.closePanel(definition);
      return;
    }
    this.dock?.getPanel(id)?.api.close();
  }

  private isPanelDeclared(id: string): boolean {
    for (const entry of toRaw(this.registeredExtensions).values()) {
      if (entry.panels?.some((panel) => panel.id === id)) return true;
    }
    return false;
  }

  private closePanel(panel: PanelDefinition): void {
    const part = viewPartOf(panel);
    if (!part) {
      this.dock?.getPanel(panel.id)?.api.close();
      return;
    }
    if (part === "right") {
      this.secondary.close(panel.id);
      return;
    }
    const state = this.partState[part];
    if (!state.views.includes(panel.id)) return;
    const views = state.views.filter((view) => view !== panel.id);
    const index = state.views.indexOf(panel.id);
    this.partState[part] = {
      ...state,
      views,
      active: state.active === panel.id ? views[Math.min(index, views.length - 1)] : state.active,
    };
  }

  showPart(part: ViewPartId): void {
    if (part === "right") this.secondary.show();
    else this.partState[part] = { ...this.partState[part], visible: true };
    this.revealedPart.value = { part };
  }

  hidePart(part: ViewPartId): void {
    if (part === "right") this.secondary.hide();
    else this.partState[part] = { ...this.partState[part], visible: false };
  }

  resetParts(): void {
    this.partState.left = emptyPart;
    this.partState.below = emptyPart;
    this.secondary.reset();
  }

  setSidebarPosition(side: "left" | "right"): void {
    this.sidebarLocation.value = side;
  }

  toggleSidebarPosition(): void {
    this.setSidebarPosition(this.sidebarLocation.value === "left" ? "right" : "left");
  }

  attach(api: DockviewApi): void {
    this.dock = api;
    this.tabsService.attach(api);
    const primary = this.panels().find((item) => item.primary);
    if (primary) {
      this.tabsService.primaryPanelId.value = primary.id;
    }
  }

  readonly themeName = ref<string | undefined>(undefined);
  private readonly fileIconResolvers = new Set<FileIconResolver>();
  private readonly editorTitleActionProviders = shallowReactive(
    new Set<(descriptor: TabDescriptor | undefined) => readonly WorkbenchAction[]>(),
  );

  registerEditorTitleActions(
    provider: (descriptor: TabDescriptor | undefined) => readonly WorkbenchAction[],
  ): () => void {
    this.editorTitleActionProviders.add(provider);
    onScopeDispose(() => {
      this.editorTitleActionProviders.delete(provider);
    });
    return () => {
      this.editorTitleActionProviders.delete(provider);
    };
  }

  getEditorTitleActions(descriptor: TabDescriptor | undefined): WorkbenchAction[] {
    return [...this.editorTitleActionProviders].flatMap((provider) => provider(descriptor));
  }

  setThemeName(name: string | undefined): void {
    this.themeName.value = name;
  }

  registerFileIconResolver(resolver: FileIconResolver): () => void {
    this.fileIconResolvers.add(resolver);
    return () => {
      this.fileIconResolvers.delete(resolver);
    };
  }

  getFileIconClass(
    name: string,
    options?: { isDir?: boolean; isExpanded?: boolean },
  ): string | undefined {
    for (const resolver of this.fileIconResolvers) {
      const result = resolver(name, options);
      if (result) return result;
    }
    return undefined;
  }
}

export type FileIconResolver = (
  name: string,
  options?: { isDir?: boolean; isExpanded?: boolean },
) => string | undefined;

const partSchema = z.object({
  views: z.array(z.string()).readonly(),
  active: z.string().optional(),
  visible: z.boolean(),
});
const emptyPart: ViewPartState = { views: [], active: undefined, visible: false };

function createWorkbenchPreferences(storage: UiStorageService) {
  const themeSchema = z.enum(["system", "dark", "light"]);
  const sidebarLocationSchema = z.enum(["left", "right"]);
  const legacy = storage.use("core:ui-workbench", {
    theme: themeSchema.default("system"),
    sidebarLocation: sidebarLocationSchema.default("left"),
  });
  const theme = storage.use(
    "core:ui-workbench:theme",
    { theme: themeSchema.default(legacy.theme) },
    new CrossTabSync(),
  );
  const sidebar = storage.use(
    "core:ui-workbench:sidebar-location",
    { sidebarLocation: sidebarLocationSchema.default(legacy.sidebarLocation) },
    new CrossTabSync(),
  );
  const activityBar = storage.use(
    "core:ui-workbench:activity-bar-location",
    { activityBarLocation: z.enum(["default", "top", "bottom", "hidden"]).default("default") },
    new CrossTabSync(),
  );
  return {
    theme: toRef(theme, "theme"),
    sidebarLocation: toRef(sidebar, "sidebarLocation"),
    activityBarLocation: toRef(activityBar, "activityBarLocation"),
  };
}

function useSystemTheme(): Ref<"dark" | "light"> {
  const media =
    typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : undefined;
  const theme = ref<"dark" | "light">(media?.matches === false ? "light" : "dark");
  if (!media) return theme;
  const update = (event: MediaQueryListEvent) => {
    theme.value = event.matches ? "dark" : "light";
  };
  media.addEventListener("change", update);
  onScopeDispose(() => media.removeEventListener("change", update));
  return theme;
}

export function createWorkbench(): UiWorkbenchService {
  const scope = Scope.createRoot();
  scope.provideAll([UiStorageService,
  UiTabsService,
  SecondarySidebarService,
  UiWorkbenchService]);
  return scope.get(UiWorkbenchService);
}
