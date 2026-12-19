import { stat } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { FileSystemError, Uri, type UriComponents } from "@harness/vscode-types";
import type { ExtHostBridge } from "./bridge.ts";
import { isWorkspaceFileScheme } from "../workspace-uri.ts";

interface FileDialogOptions {
  readonly defaultUri?: Uri;
  readonly filters?: Readonly<Record<string, readonly string[]>>;
  readonly title?: string;
}

export interface OpenDialogOptions extends FileDialogOptions {
  readonly openLabel?: string;
  readonly canSelectFiles?: boolean;
  readonly canSelectFolders?: boolean;
  readonly canSelectMany?: boolean;
}

export interface SaveDialogOptions extends FileDialogOptions {
  readonly saveLabel?: string;
}

export function createFileDialogs(bridge: ExtHostBridge) {
  async function optionsForDialog(options: FileDialogOptions) {
    const { defaultUri, filters, title } = options;
    const display = { filters, title };
    if (!defaultUri) {
      const firstRoot = bridge.getWorkspaceRoots()[0];
      if (!firstRoot) return display;
      return {
        ...display,
        defaultUri: firstRoot.toJSON(),
        defaultUriIsDirectory: true,
        ...(firstRoot.scheme === "file" ? { initialPath: firstRoot.fsPath } : {}),
      };
    }
    if (!isWorkspaceFileScheme(defaultUri.scheme))
      throw FileSystemError.Unavailable(
        `File dialogs cannot browse the ${defaultUri.scheme} scheme`,
      );
    if (defaultUri.scheme !== "file") {
      return {
        ...display,
        defaultUri: defaultUri.toJSON(),
      };
    }
    const path = defaultUri.fsPath;
    try {
      if ((await stat(path)).isDirectory()) {
        return {
          ...display,
          defaultUri: defaultUri.toJSON(),
          defaultUriIsDirectory: true,
          initialPath: path,
        };
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return {
      ...display,
      defaultUri: defaultUri.toJSON(),
      defaultUriIsDirectory: false,
      initialPath: dirname(path),
      initialName: basename(path),
    };
  }

  return {
    async showOpenDialog(options: OpenDialogOptions = {}): Promise<Uri[] | undefined> {
      const files = options.canSelectFiles ?? true;
      const folders = options.canSelectFolders ?? false;
      const mode = folders ? (files ? "any" : "directory") : "file";
      const selected = (await bridge.callMain("window.showOpenDialog", {
        ...(await optionsForDialog(options)),
        mode,
        multiple: options.canSelectMany,
        confirmLabel: options.openLabel,
      })) as readonly UriComponents[] | undefined;
      return selected?.map((value) => Uri.from(value));
    },
    async showSaveDialog(options: SaveDialogOptions = {}): Promise<Uri | undefined> {
      const selected = (await bridge.callMain("window.showSaveDialog", {
        ...(await optionsForDialog(options)),
        confirmLabel: options.saveLabel,
      })) as UriComponents | undefined;
      return selected === undefined ? undefined : Uri.from(selected);
    },
  };
}
