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
  readonly directory: FsPath;
  readonly source: SkillSource;
}

interface Skill {
  readonly name: string;
  readonly description: string;
  readonly path: FsPath;
  readonly source: SkillSource;
  readonly whenToUse?: string;
  readonly disableModelInvocation?: boolean;
}

function stripFrontmatter(content: string): string; // Strip leading YAML frontmatter block

class SkillMessage extends UserMessage {
  readonly name: string;
  readonly args?: string;
  readonly triggersStep: boolean; // defaults to false so transcript/outline/title ignore the injected skill body
}

class SkillsService {
  readonly hooks: {
    readonly roots: HookSlot<OsFsPath, readonly SkillRoot[]>; // Compute skill root directories, ordered by Builtin -> User -> Project -> Extra and registration order
  };
  readonly current: Readonly<Ref<readonly Skill[]>>; // Reactively updated snapshot of discovered skills
  useRoot(directory: FsPath, source?: SkillSource): void; // Append extra scan root; later-registered live roots take precedence
  roots(): SkillRoot[]; // Run hooks.roots, sort by source tier, and deduplicate by realpath/key (keeping last occurrence)
  discover(): Promise<Skill[]>; // Scan *.md and <name>/SKILL.md in roots() order via FsService; higher-priority names override lower ones
  refresh(): Promise<readonly Skill[]>; // Re-discover and update current snapshot
  get(name: string): Promise<Skill | undefined>; // Look up discovered skill by name
  createMessage(name: string, args?: string): Promise<SkillMessage | null>; // Build a SkillMessage for the given skill
  expand(name: string, args?: string): Promise<string | null>; // Expand the given skill into prompt text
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
  createMessage(name: string, args?: string): Promise<SkillMessage | null>;
}

// @harness/skills/ptc
const useSkillFsNamespace: () => void; // registers read-only SkillFs namespace on PtcNamespacesService
```
