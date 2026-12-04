```ts
// 可拓展的 skill 来源层级基类
abstract class SkillSource extends ExtensibleVariants {
  formatName?(name: string): string; // 可选的名称格式化钩子（如插件命名空间前缀）
  instructions?(): string | undefined; // 可选的附加指令（加载该来源的 skill 时追加）
}
class UserSkillSource extends SkillSource {}
class ProjectSkillSource extends SkillSource {}
class ExtraSkillSource extends SkillSource {}
class BuiltinSkillSource extends SkillSource {}

interface SkillRoot {
  readonly directory: string;
  readonly source: SkillSource;
}

interface Skill {
  readonly name: string;
  readonly description: string;
  readonly location: string;
  readonly source: SkillSource;
  readonly whenToUse?: string;
  readonly disableModelInvocation?: boolean;
}

function stripFrontmatter(content: string): string; // 剥离开头 YAML frontmatter 块

class SkillsService {
  readonly hooks: {
    readonly roots: HookSlot<string, readonly SkillRoot[]>; // 按顺序计算 skill 根目录，靠后项优先级更高
  };
  readonly anchors: {
    readonly user: HookAnchor; // 用户级默认根目录（~/.agents/skills）锚点
    readonly project: HookAnchor; // 项目级默认根目录（.agents/skills）锚点
  };
  useRoot(dir: string, source?: SkillSource): HookAnchor; // 在 project 之后追加额外扫描根目录，后注册且存活的根目录优先
  roots(cwd?: string): SkillRoot[]; // 运行 hooks.roots 并按 realpath 去重（保留最后一次出现）
  discover(cwd?: string): Skill[]; // 按 roots(cwd) 顺序扫描各目录中的 *.md 与 <name>/SKILL.md，高优先级同名覆盖低优先级
  get(name: string): Skill | undefined; // 按名称查找已发现的 skill
  expand(name: string, args?: string): string | null; // 展开指定 skill 为 prompt 文本
}

// @harness/skills/handlers
function useSkillsHandlers(): void; // 在 session Scope 中注册 SkillsStateSyncContract 与 SkillsRpcContract

// @harness/skills/ui
interface SkillSummary {
  readonly name: string;
  readonly description: string;
}

class UiSkillsService {
  readonly skills: ComputedRef<readonly SkillSummary[]>; // 响应式同步的当前会话 skill 列表
  expand(name: string, args?: string): Promise<string | null>;
}
```
