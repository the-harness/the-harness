import { UiEditorService, type EditorDocument } from "@harness/ui-editor";
import { appScope } from "./app-scope.ts";
import { UiWorkspaceService } from "@harness/ui-workspace";

let canonical: EditorDocument;
let aliased: EditorDocument;
const aliasChanges: Array<{ readonly eventPath: string; readonly sourceRoot: string }> = [];

export async function openWorkingCopies(root: string, alias: string) {
  const scope = appScope();
  const workspace = scope.get(UiWorkspaceService);
  const editor = scope.get(UiEditorService);
  workspace.onFileChange((event, sourceRoot) => {
    if (event.type === "unlink" && event.relativePath === "alias.txt") {
      aliasChanges.push({ eventPath: event.path, sourceRoot });
    }
  });
  canonical = await editor.openDocument(root, "canonical.txt");
  aliased = await editor.openDocument(alias, "alias.txt");
  return workingCopies();
}

export function workingCopies() {
  return {
    canonical: canonical.content,
    aliased: aliased.content,
    aliasPath: aliased.path,
    canonicalDeleted: canonical.externalDeleted,
    aliasDeleted: aliased.externalDeleted,
  };
}

export function aliasNotifications() {
  return aliasChanges;
}
