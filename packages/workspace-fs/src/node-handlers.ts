import { defineSetup, inject } from "@harness/di";
import { toNodeFsRpcOutcome } from "@harness/fs-node/errors";
import { RpcServerService } from "@harness/rpc";
import {
  createNodeFilePickerDirectory,
  listNodeFilePickerDirectory,
  resolveNodeFilePickerSavePath,
} from "./node-file-picker.ts";
import { NodeFilePickerRpcContract } from "./node-file-picker-contract.ts";
import { NodeWorkspaceBrowseRpcContract } from "./node-rpc.ts";
import { WorkspaceBrowseService } from "./node-services.ts";

export const useNodeWorkspaceBrowseRpcHandlers = defineSetup(() => {
  const browse = inject(WorkspaceBrowseService);
  inject(RpcServerService).useHandlers(NodeWorkspaceBrowseRpcContract, {
    readDir: ({ root, dir, showIgnored }) =>
      toNodeFsRpcOutcome(() => browse.readDir(root, dir, showIgnored)),
    searchFiles: ({ root, query }, ctx) =>
      toNodeFsRpcOutcome(() => browse.searchFiles(root, query, ctx.signal)),
  });
});

export const useNodeFilePickerRpcHandlers = defineSetup(() => {
  inject(RpcServerService).useHandlers(NodeFilePickerRpcContract, {
    list: listNodeFilePickerDirectory,
    createDirectory: ({ parentPath, name }) => createNodeFilePickerDirectory(parentPath, name),
    resolveSavePath: ({ directory, name }) => resolveNodeFilePickerSavePath(directory, name),
  });
});
