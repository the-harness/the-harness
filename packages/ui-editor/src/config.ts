import { Config } from "@harness/config/configuration";
import { z } from "zod";

const editorLanguageSettingsSchema = z.object({
  options: z.record(z.string(), z.unknown()).optional(),
  eol: z.string().optional(),
  diffOptions: z.record(z.string(), z.unknown()).optional(),
});

export type EditorLanguageSettings = z.infer<typeof editorLanguageSettingsSchema>;

export const FilesEolField = Config.defineField("harness:ui-editor:files.eol", z.string().optional());
export const EditorOptionsField = Config.defineField(
  "harness:ui-editor:editor",
  z.record(z.string(), z.unknown()).default({}),
);
// Language entries win over the base fields across all stages, like VS Code language overrides.
export const EditorLanguageSettingsField = Config.defineField(
  "harness:ui-editor:languages",
  z.record(z.string(), editorLanguageSettingsSchema).default({}),
);

export const DiffEditorOptionsField = Config.defineField(
  "harness:ui-editor:diff-editor",
  z.record(z.string(), z.unknown()).default({}),
);
