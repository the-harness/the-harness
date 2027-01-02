import type { FsPath } from "@harness/fs";
import type { ExtensionContributionSnapshot } from "@harness/vscode-contributions";
import picomatch from "picomatch";

export interface CustomEditorSelector {
  readonly filenamePattern?: string;
}

export interface CustomEditorContribution {
  readonly extensionId: string;
  readonly viewType: string;
  readonly displayName: string;
  readonly selector: readonly CustomEditorSelector[];
  readonly priority: "default" | "option";
}

function matchesGlob(pattern: string, path: FsPath): boolean {
  if (!pattern) return false;
  const matcher = picomatch(pattern, { dot: true, nocase: true });
  return matcher(pattern.includes("/") ? path.display : path.basename);
}

export function readCustomEditors(
  snapshots: readonly ExtensionContributionSnapshot[],
): CustomEditorContribution[] {
  return snapshots.flatMap(({ id: extensionId, contributes }) => {
    const raw = contributes.customEditors;
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((entry): CustomEditorContribution[] => {
      if (!entry || typeof entry !== "object") return [];
      const item = entry as Record<string, unknown>;
      if (typeof item.viewType !== "string" || !item.viewType) return [];
      if (!Array.isArray(item.selector)) return [];
      const selector = item.selector.flatMap((sel): CustomEditorSelector[] => {
        if (!sel || typeof sel !== "object") return [];
        const filenamePattern = (sel as { filenamePattern?: unknown }).filenamePattern;
        return typeof filenamePattern === "string" && filenamePattern
          ? [{ filenamePattern }]
          : [];
      });
      if (!selector.length) return [];
      return [
        {
          extensionId,
          viewType: item.viewType,
          displayName:
            typeof item.displayName === "string" && item.displayName
              ? item.displayName
              : item.viewType,
          selector,
          priority: item.priority === "option" ? "option" : "default",
        },
      ];
    });
  });
}

export function matchCustomEditors(
  editors: readonly CustomEditorContribution[],
  path: FsPath,
): CustomEditorContribution[] {
  return editors.filter((editor) =>
    editor.selector.some(
      (sel) => sel.filenamePattern !== undefined && matchesGlob(sel.filenamePattern, path),
    ),
  );
}

export function resolveDefaultCustomEditor(
  editors: readonly CustomEditorContribution[],
  path: FsPath,
  associations?: Record<string, string>,
): CustomEditorContribution | undefined {
  const matching = matchCustomEditors(editors, path);
  if (!matching.length) return undefined;
  if (associations) {
    for (const [pattern, viewType] of Object.entries(associations)) {
      if (!matchesGlob(pattern, path)) continue;
      if (viewType === "default") return undefined;
      const associated = matching.find((editor) => editor.viewType === viewType);
      if (associated) return associated;
    }
  }
  return matching.find((editor) => editor.priority === "default");
}
