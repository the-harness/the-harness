import {
  FsAlreadyExistsError,
  FsCrossTargetError,
  FsError,
  FsInvalidPathError,
  FsNotFoundError,
  FsOfflineError,
  FsPermissionError,
  FsUnsupportedError,
  type FsEntryType,
  type FsService,
  type OsFsPath,
} from "@harness/fs";
import type { UiWorkspaceManagerService } from "@harness/ui-workspace";
import type { VscodeConfigTarget, VscodeConfigView } from "@harness/vscode-config";
import { FilePermission, FileSystemError, FileType, Position, Range, Uri } from "@harness/vscode-types";
import {
  osFsPathToUri,
  uriToOsFsPath,
  type TextDocumentChangeEvent,
  type VscodeWorkspaceCompatService,
} from "@harness/vscode-workspace-compat";
import { isWorkspaceFileScheme, parseWorkspaceUri } from "../workspace-uri.ts";
import { updateConfiguration, type ConfigurationUpdateScope } from "./configuration.ts";

export function serializeDocumentChange(event: TextDocumentChangeEvent) {
  return {
    document: event.document.toJSON(),
    contentChanges: event.contentChanges,
    reason: event.reason,
  };
}

type Resource = string | { scheme: string; path?: string; authority?: string; query?: string };
type WorkspaceFiles = Pick<UiWorkspaceManagerService, "getRoot"> & {
  readonly activeRoots: { readonly value: readonly OsFsPath[] };
  readonly fs?: Pick<
    FsService,
    "stat" | "read" | "write" | "readDir" | "mkdir" | "delete" | "rename"
  >;
  readonly defaultHarnessId?: () => string | undefined;
  readonly resolveDocumentLanguage?: VscodeWorkspaceCompatService["resolveDocumentLanguage"];
  readonly renamePath?: (from: OsFsPath, to: OsFsPath) => Promise<void>;
  readonly saveFileEditor?: (uri: Uri) => Promise<Uri | undefined>;
  readonly saveAllFileEditors?: () => Promise<boolean>;
};
type TextEdit = {
  start: { line: number; character: number };
  end: { line: number; character: number };
  newText: string;
};

const MAX_TEXT_BYTES = 2 * 1024 * 1024;

function resourceToUri(resource: Resource): Uri {
  if (typeof resource === "string") return parseWorkspaceUri(resource);
  if (!isWorkspaceFileScheme(resource.scheme)) {
    throw new Error(`File system scheme is not supported: ${resource.scheme}`);
  }
  return Uri.from(resource);
}

function documentResourceToUri(resource: Resource): Uri {
  if (typeof resource === "string") return parseWorkspaceUri(resource);
  if (resource.scheme === "untitled") return Uri.from(resource);
  return resourceToUri(resource);
}

function fsEntryTypeToVscode(type: FsEntryType): number {
  if (type === "file") return FileType.File;
  if (type === "directory") return FileType.Directory;
  if (type === "symlink") return FileType.SymbolicLink;
  return FileType.Unknown;
}

function translateFsError(error: unknown, uri?: Uri): never {
  if (error instanceof FileSystemError) throw error;
  if (error instanceof FsError) {
    if (error.reason instanceof FsNotFoundError)
      throw FileSystemError.FileNotFound(uri ?? error.message);
    if (error.reason instanceof FsAlreadyExistsError)
      throw FileSystemError.FileExists(uri ?? error.message);
    if (error.reason instanceof FsPermissionError)
      throw FileSystemError.NoPermissions(uri ?? error.message);
    if (
      error.reason instanceof FsOfflineError ||
      error.reason instanceof FsUnsupportedError ||
      error.reason instanceof FsCrossTargetError
    ) {
      throw FileSystemError.Unavailable(error.message);
    }
    if (error.reason instanceof FsInvalidPathError) {
      if (/\bis a directory\b|EISDIR/i.test(error.message)) {
        throw FileSystemError.FileIsADirectory(uri ?? error.message);
      }
      if (/\bnot a directory\b|ENOTDIR/i.test(error.message)) {
        throw FileSystemError.FileNotADirectory(uri ?? error.message);
      }
    }
    throw error;
  }
  const code = (error as { code?: string } | undefined)?.code;
  if (code === "ENOENT") throw FileSystemError.FileNotFound(uri);
  if (code === "EEXIST") throw FileSystemError.FileExists(uri);
  if (code === "ENOTDIR") throw FileSystemError.FileNotADirectory(uri);
  if (code === "EISDIR" || code === "ERR_FS_EISDIR") throw FileSystemError.FileIsADirectory(uri);
  if (code === "EACCES" || code === "EPERM" || code === "EROFS")
    throw FileSystemError.NoPermissions(uri);
  throw error;
}

function findOsWorkspaceRoot(roots: readonly OsFsPath[], target: OsFsPath): OsFsPath | undefined {
  return [...roots]
    .sort((a, b) => b.path.length - a.path.length)
    .find((root) => target.isWithin(root));
}

function resolveRootAndPath(
  workspace: WorkspaceFiles,
  resource: Resource,
): {
  readonly uri: Uri;
  readonly root: OsFsPath;
  readonly path: OsFsPath;
  readonly relativePath: string;
} {
  const uri = resourceToUri(resource);
  const resolved = uriToOsFsPath(
    uri,
    workspace.activeRoots.value,
    workspace.defaultHarnessId?.(),
  );
  const root = resolved ? findOsWorkspaceRoot(workspace.activeRoots.value, resolved) : undefined;
  if (!resolved || !root) {
    throw FileSystemError.NoPermissions(
      `Path is outside active workspace roots: ${uri.fsPath || uri.toString()}`,
    );
  }
  const relativePath = resolved.relativeTo(root);
  if (relativePath === undefined) {
    throw FileSystemError.NoPermissions(
      `Path is outside active workspace roots: ${uri.fsPath || uri.toString()}`,
    );
  }
  return { uri, root, path: resolved, relativePath };
}

function requireFs(workspace: WorkspaceFiles): NonNullable<WorkspaceFiles["fs"]> {
  if (!workspace.fs) throw new Error("FsService is not available in main-thread workspace");
  return workspace.fs;
}

function decodeText(bytes: Uint8Array): { readonly text: string; readonly binary: boolean } {
  const sample = bytes.subarray(0, 8192);
  if (sample.includes(0)) return { text: "", binary: true };
  return { text: new TextDecoder("utf-8").decode(bytes), binary: false };
}

export function createMainThreadWorkspace(
  workspace: WorkspaceFiles,
  config: VscodeConfigView,
  compat?: VscodeWorkspaceCompatService,
  configurationSnapshot = () => config.snapshot.value,
  resolveTarget?: (key: string, target: VscodeConfigTarget) => VscodeConfigTarget,
) {
  return async (method: string, args: unknown[]): Promise<unknown> => {
    if (method === "workspace.getConfig") {
      const [key, defaultValue] = args as [string, unknown];
      return config.get(key, defaultValue);
    }
    if (method === "workspace.updateConfig") {
      const [key, value, target, remove, scope] = args as [
        string,
        unknown,
        VscodeConfigTarget?,
        boolean?,
        ConfigurationUpdateScope?,
      ];
      const requested = target ?? "workspace";
      const resolved = resolveTarget ? resolveTarget(key, requested) : requested;
      await updateConfiguration(config, key, remove ? undefined : value, resolved, scope);
      return configurationSnapshot();
    }
    if (method === "workspace.stat") {
      const { uri, path } = resolveRootAndPath(workspace, args[0] as Resource);
      try {
        const stat = await requireFs(workspace).stat(path);
        return {
          type: fsEntryTypeToVscode(stat.type),
          ctime: stat.mtimeMs,
          mtime: stat.mtimeMs,
          size: stat.size,
          ...(stat.writable === false ? { permissions: FilePermission.Readonly } : {}),
        };
      } catch (error) {
        translateFsError(error, uri);
      }
    }
    if (method === "workspace.readFile" || method === "workspace.readFileBytes") {
      const { uri, path } = resolveRootAndPath(workspace, args[0] as Resource);
      try {
        const res = await requireFs(workspace).read(
          path,
          method === "workspace.readFileBytes" ? undefined : { maxBytes: MAX_TEXT_BYTES },
        );
        if (method === "workspace.readFileBytes") {
          return Array.from(res.bytes);
        }
        return new TextDecoder("utf-8").decode(res.bytes);
      } catch (error) {
        translateFsError(error, uri);
      }
    }
    if (method === "workspace.writeFile" || method === "workspace.writeFileBytes") {
      const [resource, content, options] = args as [
        Resource,
        string | Uint8Array | number[],
        { create?: boolean; overwrite?: boolean }?,
      ];
      const { uri, root, path, relativePath } = resolveRootAndPath(workspace, resource);
      const bytes =
        method === "workspace.writeFileBytes"
          ? content instanceof Uint8Array
            ? content
            : new Uint8Array(content as number[])
          : new TextEncoder().encode(content as string);
      try {
        await requireFs(workspace).write(path, bytes, {
          create: options?.create ?? true,
          overwrite: options?.overwrite ?? true,
        });
      } catch (error) {
        translateFsError(error, uri);
      }
      const parent = relativePath.includes("/")
        ? relativePath.slice(0, relativePath.lastIndexOf("/"))
        : "";
      workspace.getRoot(root).refreshDir?.(parent);
      return undefined;
    }
    if (method === "workspace.readDirectory") {
      const { uri, path } = resolveRootAndPath(workspace, args[0] as Resource);
      try {
        const result = await requireFs(workspace).readDir(path);
        return result.entries.map((entry) => [entry.name, fsEntryTypeToVscode(entry.type)]);
      } catch (error) {
        translateFsError(error, uri);
      }
    }
    if (method === "workspace.createDirectory") {
      const { uri, root, path, relativePath } = resolveRootAndPath(workspace, args[0] as Resource);
      if (!relativePath) return undefined;
      try {
        await requireFs(workspace).mkdir(path);
      } catch (error) {
        translateFsError(error, uri);
      }
      const parent = relativePath.includes("/")
        ? relativePath.slice(0, relativePath.lastIndexOf("/"))
        : "";
      workspace.getRoot(root).refreshDir?.(parent);
      return undefined;
    }
    if (method === "workspace.delete") {
      const [resource, options] = args as [Resource, { recursive?: boolean; useTrash?: boolean }?];
      if (options?.useTrash)
        throw FileSystemError.Unavailable("Moving files to trash is not supported");
      const { uri, root, path, relativePath } = resolveRootAndPath(workspace, resource);
      if (!relativePath) throw new Error("Cannot delete workspace root");
      const fs = requireFs(workspace);
      try {
        const entry = await fs.stat(path);
        if (entry.type === "directory" && !options?.recursive) {
          if ((await fs.readDir(path)).entries.length) {
            throw new Error("Directory is not empty");
          }
        }
        await fs.delete(path, { recursive: true });
      } catch (error) {
        translateFsError(error, uri);
      }
      const parent = relativePath.includes("/")
        ? relativePath.slice(0, relativePath.lastIndexOf("/"))
        : "";
      workspace.getRoot(root).refreshDir?.(parent);
      return undefined;
    }
    if (method === "workspace.rename") {
      const [source, target, options] = args as [Resource, Resource, { overwrite?: boolean }?];
      const from = resolveRootAndPath(workspace, source);
      const to = resolveRootAndPath(workspace, target);
      if (!from.relativePath || !to.relativePath) {
        throw new Error("Cannot rename workspace root");
      }
      if (!from.root.equals(to.root)) {
        throw FileSystemError.Unavailable("Renaming across workspace roots is not supported");
      }
      if (from.path.path === to.path.path) return undefined;
      const fs = requireFs(workspace);
      try {
        if (!from.path.equals(to.path)) {
          let targetExists = false;
          try {
            await fs.stat(to.path);
            targetExists = true;
          } catch (error) {
            if (!(error instanceof FsError) || !(error.reason instanceof FsNotFoundError)) {
              throw error;
            }
          }
          if (targetExists) {
            if (!options?.overwrite) throw FileSystemError.FileExists(to.uri);
            await fs.delete(to.path, { recursive: true });
          }
        }
        if (workspace.renamePath) await workspace.renamePath(from.path, to.path);
        else if (compat) await compat.renamePath(from.path, to.path);
        else await fs.rename(from.path, to.path);
      } catch (error) {
        translateFsError(error, from.uri);
      }
      const fromParent = from.relativePath.includes("/")
        ? from.relativePath.slice(0, from.relativePath.lastIndexOf("/"))
        : "";
      const toParent = to.relativePath.includes("/")
        ? to.relativePath.slice(0, to.relativePath.lastIndexOf("/"))
        : "";
      const service = workspace.getRoot(from.root);
      service.refreshDir?.(fromParent);
      if (toParent !== fromParent) service.refreshDir?.(toParent);
      return undefined;
    }
    if (method === "workspace.resolveDocumentLanguage") {
      const [path, firstLine] = args as [string, string];
      return workspace.resolveDocumentLanguage?.(path, firstLine) ?? "plaintext";
    }
    if (method === "workspace.openTextDocument") {
      const uri = documentResourceToUri(args[0] as Resource);
      const untitledOptions = args[1] as { language?: string; content?: string } | undefined;
      if (compat) return (await compat.openTextDocument(uri, untitledOptions)).toJSON();
      if (uri.scheme === "untitled") {
        const text = untitledOptions?.content ?? "";
        return {
          uri: uri.toJSON(),
          text,
          languageId: untitledOptions?.language ?? "plaintext",
          version: 1,
          eol: text.includes("\r\n") ? 2 : 1,
          isDirty: text.length > 0,
          isUntitled: true,
        };
      }
      const { path } = resolveRootAndPath(workspace, uri);
      const res = await requireFs(workspace).read(path, { maxBytes: MAX_TEXT_BYTES });
      const { text, binary } = decodeText(res.bytes);
      if (binary) throw new Error(`Cannot open text document: ${path.display}`);
      return {
        uri: osFsPathToUri(path, workspace.defaultHarnessId?.()).toJSON(),
        text,
        languageId: "plaintext",
        version: 1,
        eol: text.includes("\r\n") ? 2 : 1,
        isDirty: false,
      };
    }
    if (method === "workspace.saveTextDocument") {
      if (!compat) return false;
      return await (await compat.openTextDocument(documentResourceToUri(args[0] as Resource))).save();
    }
    if (method === "workspace.save") {
      const uri = Uri.from(args[0] as Parameters<typeof Uri.from>[0]);
      return (await workspace.saveFileEditor?.(uri))?.toJSON();
    }
    if (method === "workspace.saveAll") {
      return (await workspace.saveAllFileEditors?.()) ?? false;
    }
    if (method === "workspace.applyEdit") {
      if (!compat) return false;
      const [entries] = args as [[Resource, TextEdit[]][]];
      return await compat.applyEdit(
        entries.map(([resource, edits]) => [
          documentResourceToUri(resource),
          edits.map((edit) => ({
            range: new Range(
              new Position(edit.start.line, edit.start.character),
              new Position(edit.end.line, edit.end.character),
            ),
            newText: edit.newText,
          })),
        ]),
      );
    }
    return undefined;
  };
}
