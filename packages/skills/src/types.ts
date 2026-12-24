import type { FsPath } from "@harness/fs";
import { ExtensibleVariants, variant } from "@harness/variants";

export abstract class SkillSource extends ExtensibleVariants {
  formatName?(name: string): string;
  instructions?(): string | undefined;
}

@variant("core:skills:source-user")
export class UserSkillSource extends SkillSource {}

@variant("core:skills:source-project")
export class ProjectSkillSource extends SkillSource {}

@variant("core:skills:source-extra")
export class ExtraSkillSource extends SkillSource {}

@variant("core:skills:source-builtin")
export class BuiltinSkillSource extends SkillSource {}

export interface SkillRoot {
  readonly directory: FsPath;
  readonly source: SkillSource;
}

export interface Skill {
  readonly name: string;
  readonly description: string;
  readonly path: FsPath;
  readonly source: SkillSource;
  readonly whenToUse?: string;
  readonly disableModelInvocation?: boolean;
}
