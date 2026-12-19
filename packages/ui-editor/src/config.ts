import { Config } from "@harness/ui-config";
import { z } from "zod";

const editorLanguageSettingsSchema = z.object({
  options: z.record(z.string(), z.unknown()).optional(),
  eol: z.string().optional(),
  diffOptions: z.record(z.string(), z.unknown()).optional(),
});

export type EditorLanguageSettings = z.infer<typeof editorLanguageSettingsSchema>;

export const FilesEolField = Config.defineField("harness:ui-editor:files.eol", z.string());
export const EditorOptionsField = Config.defineField(
  "harness:ui-editor:editor",
  z.record(z.string(), z.unknown()),
);
// Language entries win over the base fields across all stages, like VS Code language overrides.
export const EditorLanguageSettingsField = Config.defineField(
  "harness:ui-editor:languages",
  z.record(z.string(), editorLanguageSettingsSchema),
);

export const DiffEditorOptionsField = Config.defineField(
  "harness:ui-editor:diff-editor",
  z.record(z.string(), z.unknown()),
);
