import { Config } from "@harness/ui-config";

export interface EditorLanguageSettings {
  readonly options?: Record<string, unknown>;
  readonly eol?: string;
}

export const FilesEolField = Config.defineField<string, typeof Config>("harness:ui-editor:files.eol");
export const EditorOptionsField = Config.defineField<Record<string, unknown>, typeof Config>(
  "harness:ui-editor:editor",
);
// Language entries win over the base fields across all stages, like VS Code language overrides.
export const EditorLanguageSettingsField = Config.defineField<
  Record<string, EditorLanguageSettings>,
  typeof Config
>("harness:ui-editor:languages");
