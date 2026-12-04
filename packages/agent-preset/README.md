```ts
interface AgentPresetIcon {
  readonly src: string; // 图片 URL 或 data URL
  readonly monochrome?: boolean; // 为 true 时按透明度作为遮罩，使用当前文字颜色
}

abstract class AgentPreset extends ExtensibleVariants {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly icon?: AgentPresetIcon;
  readonly modelManaged?: boolean; // 为 true 时表示 preset 自带模型管理，不依赖 harness 侧选择模型
  readonly models?: readonly AgentPresetModel[]; // preset 自带的模型列表（如 ACP 服务端返回的模型）
  readonly defaultModelId?: string; // preset 默认模型 ID
  readonly modes?: readonly AgentPresetMode[]; // preset 自带的运行模式列表
  readonly defaultModeId?: string; // preset 默认运行模式 ID
  prepare(): void; // 在当前 session EffectScope 中预备轻量能力（如 slash commands），切换 preset 时自动注销重建
  abstract setup(): void; // 在当前 agent EffectScope 中执行装配
}

class AgentPresetRegistry {
  readonly presets: ReadonlyMap<string, AgentPreset>; // 响应式只读视图
  readonly defaultId: string | undefined; // 当前最早注册的 preset ID
  usePreset(preset: AgentPreset): void; // 在当前 EffectScope 中注册，scope dispose 时自动注销
}

// ./ui
interface SessionPresetSelection {
  readonly presets: ComputedRef<readonly ChatPreset[]>;
  readonly selectedPreset: ComputedRef<ChatPreset | undefined>;
  readonly preset: WritableComputedRef<string>; // 当前会话 Agent Preset ID（草稿态可切换）
  readonly isPresetLocked: ComputedRef<boolean>; // 已有历史、运行中或非草稿会话时为 true
  refreshPresets(): Promise<void>; // 重新读取动态注册的 preset 元数据
}

class UiAgentPresetService {
  readonly presets: ComputedRef<readonly ChatPreset[]>;
  readonly selectedPreset: ComputedRef<ChatPreset | undefined>;
  readonly preset: WritableComputedRef<string>;
  refreshPresets(): Promise<void>;
  forSession(sessionId: string): SessionPresetSelection;
}

// ./workbench
function useAgentPresetWorkbench(): void; // 注册 Preset 选择器到 Composer 槽位
```
