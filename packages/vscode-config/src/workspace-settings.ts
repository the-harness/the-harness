import type { OsFsPath } from "@harness/fs";
import {
  applyEdits,
  modify,
  parse,
  type FormattingOptions,
  type ParseError,
} from "jsonc-parser";
import { getCurrentScope, onScopeDispose, shallowReactive } from "reactivity";
import type { WorkspaceSettings } from "./index.ts";

export interface WorkspaceSettingsFileEvent {
  readonly type: "create" | "change" | "delete";
  readonly path: OsFsPath;
}

export interface UseWorkspaceSettingsOptions {
  readonly root: OsFsPath;
  readonly readFile: (path: OsFsPath) => Promise<string | undefined>;
  readonly writeFile: (path: OsFsPath, content: string) => Promise<void>;
  readonly isDirty?: (path: OsFsPath) => boolean;
  readonly onFileChange?: (listener: (event: WorkspaceSettingsFileEvent) => void) => () => void;
  readonly reloadDelayMs?: number;
}

function detectFormatting(text: string): FormattingOptions {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const match = text.match(/^[ \t]+(?=")/m);
  if (match) {
    const indent = match[0]!;
    if (indent.startsWith("\t")) {
      return { tabSize: 2, insertSpaces: false, eol };
    }
    return { tabSize: Math.max(1, indent.length), insertSpaces: true, eol };
  }
  return { tabSize: 2, insertSpaces: true, eol };
}

function parseSettingsObject(
  text: string,
): { readonly ok: true; readonly values: Record<string, unknown> } | { readonly ok: false } {
  if (!text.trim()) return { ok: true, values: {} };
  const errors: ParseError[] = [];
  const parsed = parse(text, errors, { allowTrailingComma: true });
  if (errors.length > 0 || parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false };
  }
  return { ok: true, values: parsed as Record<string, unknown> };
}

function syncMap(target: Map<string, unknown>, next: Record<string, unknown>): void {
  for (const key of [...target.keys()]) {
    if (!Object.hasOwn(next, key)) target.delete(key);
  }
  for (const [key, value] of Object.entries(next)) {
    if (value === undefined) {
      target.delete(key);
    } else if (!Object.is(target.get(key), value)) {
      target.set(key, value);
    }
  }
}

export function useWorkspaceSettings(
  options: UseWorkspaceSettingsOptions,
): WorkspaceSettings {
  if (!getCurrentScope()?.active) {
    throw new Error("useWorkspaceSettings() requires an active EffectScope");
  }

  const settingsPath = options.root.join(".vscode", "settings.json");
  const vscodeDirPath = options.root.join(".vscode");
  const reloadDelayMs = options.reloadDelayMs ?? 100;
  const values = shallowReactive(new Map<string, unknown>());

  let disposed = false;
  let writeChain: Promise<void> = Promise.resolve();
  let activeWrites = 0;
  let pendingReload = false;
  let generation = 0;
  let reloadTimer: ReturnType<typeof setTimeout> | undefined;
  let lastWrittenText: string | undefined;

  const cancelReloadTimer = () => {
    if (reloadTimer !== undefined) {
      clearTimeout(reloadTimer);
      reloadTimer = undefined;
    }
  };

  const reload = async (): Promise<void> => {
    if (disposed || activeWrites > 0) return;
    const startGeneration = generation;
    let content: string | undefined;
    try {
      content = await options.readFile(settingsPath);
    } catch {
      return;
    }
    if (disposed || activeWrites > 0 || generation !== startGeneration) return;
    if (content === undefined) {
      lastWrittenText = undefined;
      values.clear();
      return;
    }
    if (lastWrittenText !== undefined && content === lastWrittenText) {
      lastWrittenText = undefined;
      return;
    }
    lastWrittenText = undefined;
    const parsed = parseSettingsObject(content);
    if (!parsed.ok) return;
    syncMap(values, parsed.values);
  };

  const scheduleReload = () => {
    if (disposed) return;
    if (activeWrites > 0) {
      pendingReload = true;
      return;
    }
    cancelReloadTimer();
    reloadTimer = setTimeout(() => {
      reloadTimer = undefined;
      void reload();
    }, reloadDelayMs);
  };

  void reload();

  const stopWatch = options.onFileChange?.((event) => {
    if (disposed) return;
    if (event.path.key === settingsPath.key) {
      if (event.type === "delete") {
        cancelReloadTimer();
        generation++;
        lastWrittenText = undefined;
        values.clear();
        return;
      }
      scheduleReload();
    } else if (event.path.key === vscodeDirPath.key && event.type === "delete") {
      cancelReloadTimer();
      generation++;
      lastWrittenText = undefined;
      values.clear();
    }
  });

  onScopeDispose(() => {
    disposed = true;
    cancelReloadTimer();
    stopWatch?.();
  });

  const enqueueWrite = (task: () => Promise<void>): Promise<void> => {
    activeWrites++;
    generation++;
    const run = writeChain.then(task, task);
    writeChain = run.catch(() => {});
    return run.finally(() => {
      generation++;
      activeWrites--;
      if (activeWrites === 0 && pendingReload && !disposed) {
        pendingReload = false;
        scheduleReload();
      }
    });
  };

  return {
    values,
    set: (key: string, value: unknown): Promise<void> =>
      enqueueWrite(async () => {
        if (options.isDirty?.(settingsPath)) {
          throw new Error(
            "Unable to write into workspace settings because the file has unsaved changes.",
          );
        }
        const currentText = await options.readFile(settingsPath);
        if (currentText === undefined && value === undefined) {
          values.delete(key);
          return;
        }
        const baseText = currentText ?? "{}\n";
        const parsed = parseSettingsObject(baseText);
        if (!parsed.ok) {
          throw new Error(
            "Unable to write into workspace settings because the file has syntax errors.",
          );
        }
        const edits = modify(baseText, [key], value, {
          formattingOptions: detectFormatting(baseText),
        });
        const nextText = applyEdits(baseText, edits);
        if (nextText !== currentText) {
          lastWrittenText = nextText;
          await options.writeFile(settingsPath, nextText);
        }
        if (value === undefined) values.delete(key);
        else values.set(key, value);
      }),
  };
}
