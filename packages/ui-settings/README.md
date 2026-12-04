```ts
type SettingsCategory = "all" | (string & {});
type SettingsScope = "global" | "harness";

interface SettingsTargetHarness {
  readonly harnessId: string;
  readonly name: string;
  readonly location?: string;
  readonly connected?: boolean;
}

interface SettingsHarnessHost {
  readonly harnesses: ComputedRef<readonly SettingsTargetHarness[]>;
  readonly defaultHarnessId: ComputedRef<string | undefined>;
  scope(harnessId: string): Scope;
}

interface SettingsSectionDefinition {
  readonly id: string; // 同 id 的贡献合并到同一分类下
  readonly label?: string;
  readonly component: Component;
  readonly display?: "inline" | "full" | "exclusive"; // 默认 "inline"；"exclusive" 仅在单独选中时挂载
  readonly search?: "rows" | "section" | false; // 默认 "rows"
  readonly scope?: SettingsScope; // 默认 "global"；"harness" 随目标 Harness 作用域切换
}

interface ResolvedSettingsSection {
  readonly id: string;
  readonly label: string;
  readonly contributions: readonly SettingsSectionDefinition[]; // 同一分类内的各项保留各自的作用域
  readonly display: "inline" | "full" | "exclusive";
  readonly search: "rows" | "section" | false;
  readonly hasHarnessSettings: boolean; // 分类中包含目标 Harness 的设置
}

interface BuiltinSettingsAnchors {
  readonly appearance: HookAnchor;
  readonly layout: HookAnchor;
}

const AppearanceSettingsSlot: UiSlot // Appearance controls; the default slot renders the built-in fallback.

class UiSettingsService {
  readonly request: ShallowRef<{ readonly category?: SettingsCategory; readonly harnessId?: string; readonly seq: number } | undefined>;
  readonly targetHarnessId: Ref<string | undefined>;
  readonly harnessHost: ShallowRef<SettingsHarnessHost | undefined>;
  readonly anchors: BuiltinSettingsAnchors; // 内置分类锚点，供 HookPosition 相对定位
  readonly sections: ComputedRef<readonly ResolvedSettingsSection[]>; // 按注册顺序聚合后的设置分类列表
  open(category?: SettingsCategory, harnessId?: string): void; // 打开全局设置并切换到指定分类与目标 Harness
  useHarnessHost(host: SettingsHarnessHost): void; // 在当前 EffectScope 中挂载多 Harness 作用域提供方
  use(section: SettingsSectionDefinition, position?: HookPosition): HookAnchor; // 在当前 EffectScope 中注册设置分类，随 Scope 自动卸载
}

const SettingsPanel: Component<{
  inDialog?: boolean; // Renders under the dialog's own title.
  category?: SettingsCategory;
  onReset?: () => void;
  onSidebarSide?: (side: "left" | "right") => void;
  onOpenPanel?: (id: string) => void;
}>

// SettingsPanel 暴露的实例方法。
interface SettingsPanelInstance {
  focus(): void; // 聚焦搜索框；模型提供商分类保留内部已取得的焦点。
  focusSearch(): void; // 聚焦搜索框。
}
```
