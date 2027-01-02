```ts
class SkillFsPath extends FsPath {
  readonly skill: string; // "" for root "skill://"
  readonly path: string; // normalized relative POSIX path inside the skill
  readonly scope?: string; // optional URI scope segment ("skill://<scope>/...")
  join(...segments: readonly string[]): SkillFsPath;
}

class BuiltinSkillsService {
  useSkill(name: string, files: Readonly<Record<string, string | Uint8Array>>): void; // Mount in-memory builtin skill files under skill://<name>/
  listNames(): readonly string[];
  getFiles(name: string): ReadonlyMap<string, Uint8Array> | undefined;
}

// @harness/builtin-skills/setups
function useBuiltinSkillsProvider(): void; // Register SkillFsPath FsProvider on FsService
function useBuiltinSkillsRoot(): void; // Register skill:// BuiltinSkillSource root on session SkillsService
```
