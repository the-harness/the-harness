import { defineSetup, inject, optionalInject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestStore } from "@harness/session-digest";
import { StateSyncServerService } from "@harness/state-sync";
import { StreamServerService } from "@harness/stream";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
import { WorkspaceStateSyncContract } from "./contract.ts";
import {
  createFilePickerDirectory,
  listFilePickerDirectory,
  resolveFilePickerSavePath,
} from "./file-picker.ts";
import { FilePickerRpcContract } from "./file-picker-contract.ts";
import { WorkspaceFsService } from "./node-services.ts";
import { WorkspaceRpcContract, WorkspaceStreamContract, workspaceRootsField } from "./rpc.ts";

export const useWorkspaceStateSyncHandlers = defineSetup(() => {
  const workspaces = inject(WorkspaceCatalog);
  inject(StateSyncServerService).useHandlers(WorkspaceStateSyncContract, {
    items: () => workspaces.host,
  });
});

export const useWorkspaceRpcHandlers = defineSetup(() => {
  const fs = inject(WorkspaceFsService);
  const digestStore = optionalInject(SessionDigestStore);
  inject(RpcServerService).useHandlers(WorkspaceRpcContract, {
    browseRoot: () => ({ root: fs.getDefaultRoot() }),
    readDir: (input: { root: string; relativePath?: string; showIgnored?: boolean }) =>
      fs.readDir(input.root, input.relativePath, input.showIgnored),
    searchFiles: (input: { root: string; query: string }, ctx: { signal?: AbortSignal }) =>
      fs.searchFiles(input.root, input.query, ctx.signal),
    readFile: (input: { root: string; relativePath: string }) =>
      fs.readFile(input.root, input.relativePath),
    writeFile: (input: {
      root: string;
      relativePath: string;
      content: string;
      expectedMtimeMs?: number;
    }) => fs.writeFile(input.root, input.relativePath, input.content, input.expectedMtimeMs),
    createFile: (input: { root: string; relativePath: string; content?: string }) =>
      fs.createFile(input.root, input.relativePath, input.content),
    createDir: (input: { root: string; relativePath: string }) =>
      fs.createDir(input.root, input.relativePath),
    renamePath: (input: {
      root: string;
      oldRelativePath: string;
      newRelativePath: string;
    }) => fs.renamePath(input.root, input.oldRelativePath, input.newRelativePath),
    deletePath: (input: { root: string; relativePath: string }) =>
      fs.deletePath(input.root, input.relativePath),
    readFileStream: (input: { root: string; relativePath: string }) =>
      fs.readFileStream(input.root, input.relativePath),
    writeFileStream: (
      input: { root: string; relativePath: string },
      ctx: { binaryInput?: ReadableStream<Uint8Array>; signal?: AbortSignal },
    ) => fs.writeFileStream(input.root, input.relativePath, ctx.binaryInput!, ctx.signal),
    setSessionRoots: (input: unknown) => {
      const { sessionId, roots } = WorkspaceRpcContract.endpoints.setSessionRoots.input.parse(input);
      digestStore?.get(sessionId).set(workspaceRootsField, roots);
    },
  });
});

export const useWorkspaceStreamHandlers = defineSetup(() => {
  const fs = inject(WorkspaceFsService);
  inject(StreamServerService).useHandlers(WorkspaceStreamContract, {
    watchRoots: (input: { roots: string[] }, ctx: { signal?: AbortSignal }) =>
      fs.watchRootsStream(input.roots, ctx.signal),
  });
});

export const useFilePickerHandlers = defineSetup(() => {
  inject(RpcServerService).useHandlers(FilePickerRpcContract, {
    list: listFilePickerDirectory,
    createDirectory: ({ parentPath, name }: { parentPath: string; name: string }) =>
      createFilePickerDirectory(parentPath, name),
    resolveSavePath: ({ directory, name }: { directory: string; name: string }) =>
      resolveFilePickerSavePath(directory, name),
  });
});
