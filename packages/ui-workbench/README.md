```ts
defineUiSlot<TProps extends object = Record<string, never>>(): UiSlot<TProps>
const ChatInputNotificationSlot: UiSlot<{ readonly sessionId?: string }>
const StatusBarSlot: UiSlot
const ViewProgressSlot: UiSlot<{ readonly viewId: string }> // Workbench view header progress.
const WorkbenchViewPart: Component<{
  part: ViewPartId;
  onMenu?: (event: MouseEvent | KeyboardEvent, viewId: string) => void;
}> // 渲染一个视图 Part：标题或视图切换栏、标题动作与视图内容；#header / #footer 插槽

type PanelTitleAction = WorkbenchAction | {
  id: string;
  title: string;
  icon: string;
  menu: () => readonly ResolvedMenuGroup[]; // 在视图标题按钮旁打开菜单
};

interface PanelDefinition {
  id: string;
  title: string;
  icon: string;
  component: Component;
  location: "left" | "right" | "below" | "within";
  presentation?: "editor" | "view";
  primary?: boolean; // 固定在主编辑区首位且不可关闭、不可拖拽
  titleActions?: PanelTitleAction[];
}

interface TabMenuContext {
  readonly tabId: string;
  readonly afterClose?: () => void; // 关闭动作完成后恢复视图焦点
}

type WorkbenchMenuTarget =
  | { readonly area: "titlebar" | "activityBar" | "statusbar" }
  | { readonly area: "view"; readonly panelId: string };

type WorkbenchMenuContext = WorkbenchMenuTarget & {
  readonly region?: "left" | "right" | "below";
  readonly visibleRegions: ReadonlySet<string | undefined>;
  readonly visiblePanels: ReadonlySet<string>;
  readonly panels: readonly PanelDefinition[];
  readonly statusItems: readonly { readonly id: string; readonly name?: string; readonly text: string }[];
  readonly hiddenStatusItems: readonly string[];
  readonly toggleRegion: (region: "left" | "right" | "below") => void;
  readonly togglePanel: (id: string) => Promise<void>;
  readonly toggleStatusItem: (id: string) => Promise<void>;
  readonly setActivityBarPosition: (position: "default" | "top" | "bottom" | "hidden") => Promise<void>;
  readonly resetLayout: () => void;
};

interface CodeMenuContext {
  readonly code: string;
  readonly language: string;
  readonly selection: string;
  readonly selectAll: () => void;
}

type ViewPartId = "left" | "right" | "below";

interface ViewPartState {
  readonly views: readonly string[]; // 该 Part 中打开的视图，按切换栏顺序
  readonly active: string | undefined;
  readonly visible: boolean; // 用户意图；窄屏自动隐藏不改写它
}

viewPartOf(panel: PanelDefinition | undefined): ViewPartId | undefined // 视图所属的 Part；编辑器返回 undefined

// 可拓展接口：贡献面板标题栏动作
interface UiWorkbenchHooks {
  readonly panelTitleActions: HookSlot<string, readonly PanelTitleAction[]>; // 按 panelId 贡献面板标题栏动作
}

interface WorkbenchShortcuts {
  readonly openSettings: KeybindingHandle;
  readonly openKeybindings: KeybindingHandle;
  readonly commandPalette: KeybindingHandle;
  readonly toggleSidebar: KeybindingHandle;
  readonly toggleBottomPanel: KeybindingHandle;
}

class UiWorkbenchService {
  readonly hooks: UiWorkbenchHooks;
  readonly shortcuts: WorkbenchShortcuts | undefined;
  readonly codeMenu: Menu<CodeMenuContext, "clipboard">; // Scoped menus for read-only code blocks.
  readonly manageMenu: Menu<ManageMenuContext, "settings" | "commands">; // 管理齿轮按钮菜单，支持扩展贡献入口
  readonly activityBarMenu: Menu<WorkbenchMenuContext, "position">; // Activity Bar Position 子菜单
  readonly menu: Menu<WorkbenchMenuContext, "views" | "activity" | "position" | "visibility" | "reset">; // Scoped workbench context-menu contributions.
  readonly extensions: ReadonlyMap<string, WorkbenchExtension>; // 响应式视图，成员由注册作用域管理
  readonly themePreference: Ref<"system" | "dark" | "light">; // 持久化配色偏好，system 跟随系统
  readonly theme: ComputedRef<"dark" | "light">; // 由偏好与系统配色解析出的当前配色
  setThemeKind(kind: "dark" | "light" | undefined): void; // 激活的外观来源决定基础配色，undefined 时回到偏好与系统配色
  readonly sidebarLocation: Ref<"left" | "right">;
  readonly activityBarLocation: Ref<"default" | "top" | "bottom" | "hidden">; // 持久化活动栏位置，跨标签页同步
  use(extension: WorkbenchExtension): void; // 在当前 EffectScope 中注册扩展，随 Scope 自动卸载
  readonly parts: { readonly [P in ViewPartId]: ViewPartState }; // 持久化的侧栏与底部面板状态
  registerSecondarySource(source: () => SecondarySidebarService): void; // 注册当前激活 workspace 的 SecondarySidebarService 来源
  readonly revealedPart: ShallowRef<{ readonly part: ViewPartId } | undefined>; // 最近一次显式展示 Part 的请求
  panels(): PanelDefinition[];
  open(panelId: string): void; // 视图进入所属 Part 并展示；编辑器进入编辑区
  close(panelId: string): void;
  showPart(part: ViewPartId): void;
  hidePart(part: ViewPartId): void;
  resetParts(): void;
  setSidebarPosition(side: "left" | "right"): void;
  toggleSidebarPosition(): void;
  registerFileIconResolver(resolver: FileIconResolver): () => void;
  getFileIconClass(name: string, options?: { isDir?: boolean; isExpanded?: boolean }): string | undefined;
  registerEditorTitleActions(provider: (descriptor: TabDescriptor | undefined) => readonly WorkbenchAction[]): () => void;
  getEditorTitleActions(descriptor: TabDescriptor | undefined): WorkbenchAction[];
  attach(api: DockviewApi): void;
  readonly primaryTarget: ShallowRef<PrimaryViewTarget | undefined>;
  readonly primaryView: ComputedRef<PrimaryViewMatch | undefined>;
  usePrimary(contribution: PrimaryViewContribution): void; // 注册主槽位视图贡献，随 Scope 自动卸载
  openPrimary(kind: string, id?: string): void; // 切换主槽位目标并聚焦主槽位 Tab
  clearPrimary(): void;
}

const PRIMARY_PANEL_ID = "primary";

interface PrimaryViewTarget {
  readonly kind: string;
  readonly id?: string;
}

interface PrimaryViewMatch {
  readonly title: string;
  readonly icon: string;
  readonly component: Component;
  readonly props?: Record<string, unknown>;
  readonly titleActions?: readonly PanelTitleAction[];
}

interface PrimaryViewContribution {
  readonly id: string;
  readonly priority: number;
  resolve(target: PrimaryViewTarget | undefined): PrimaryViewMatch | undefined;
}
```

```ts
export type PanelTitleAction = (WorkbenchAction & {
  buttonRef?: (button: HTMLButtonElement | null) => void; // Receives the mounted title button and null on unmount.
}) | {
  id: string;
  title: string;
  icon: string;
  menu: () => readonly ResolvedMenuGroup[];
};
```
