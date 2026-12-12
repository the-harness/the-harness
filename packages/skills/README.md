```ts
// Extensible base class for skill source tiers
abstract class SkillSource extends ExtensibleVariants {
  formatName?(name: string): string; // Optional name formatting hook (e.g. plugin namespace prefix)
  instructions?(): string | undefined; // Optional extra instructions appended when loading skills from this source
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

function stripFrontmatter(content: string): string; // Strip leading YAML frontmatter block

class SkillsService {
  readonly hooks: {
    readonly roots: HookSlot<string, readonly SkillRoot[]>; // Compute skill root directories, ordered by User -> Project -> Extra and registration order
  };
  useRoot(dir: string, source?: SkillSource): void; // Append extra scan root; later-registered live roots take precedence
  roots(cwd?: string): SkillRoot[]; // Run hooks.roots, sort by source tier, and deduplicate by realpath (keeping last occurrence)
  discover(cwd?: string): Skill[]; // Scan *.md and <name>/SKILL.md in roots(cwd) order; higher-priority names override lower ones
  get(name: string): Skill | undefined; // Look up discovered skill by name
  expand(name: string, args?: string): string | null; // Expand the given skill into prompt text
}

// @harness/skills/setups
function useSkillsStateSyncHandlers(): void; // Register SkillsStateSyncContract in session Scope
function useSkillsRpcHandlers(): void; // Register SkillsRpcContract in session Scope

// @harness/skills/ui
interface SkillSummary {
  readonly name: string;
  readonly description: string;
}

class UiSkillsService {
  readonly skills: ComputedRef<readonly SkillSummary[]>; // Reactively synced skill list for the current session
  expand(name: string, args?: string): Promise<string | null>;
}
```
