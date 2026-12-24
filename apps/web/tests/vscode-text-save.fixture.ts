import { effectScope, ref } from "vue";
import { FsService, OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { UiConfigService } from "@harness/config/ui";
import { UiEditorService } from "@harness/ui-editor";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { VscodeWorkspaceCompatService } from "@harness/vscode-workspace-compat";
import { createMockFsService } from "./fs-fixture-helper.ts";
import { runInInjectionContext } from "../../../packages/di/src/instantiation.ts";
import { runTextDocumentSaveParticipants } from "../../../packages/vscode-ext-host/src/main-thread/text-document-save.ts";

const bridge = window as typeof window & {
  saveFixtureRead(): Promise<string>;
  saveFixtureWrite(text: string): Promise<void>;
  saveFixtureExecute(id: number, command: string, args: unknown[]): Promise<unknown>;
  saveFixtureCancel(id: number): Promise<void>;
};
let files: UiEditorService;
let workspace: VscodeWorkspaceCompatService;
let path: string;
let fileOsPath: OsFsPath;
let requestId = 0;

export function start(root: string) {
  const scope = effectScope();
  path = root + "/sample.txt";
  const rootOsPath = OsFsPath.create({
    harnessId: "local" as HarnessId,
    path: root,
  });
  fileOsPath = rootOsPath.join("sample.txt");
  const workspaceFiles = {
    activeRoots: ref([rootOsPath]),
    onFileChange: () => () => {},
    getRoot: () => ({
      refreshDir() {},
    }),
  };
  const fsService = createMockFsService(root, {
    async readFile() {
      const content = await bridge.saveFixtureRead();
      return { content, size: content.length, mtimeMs: 1 };
    },
    async writeFile(_relative, text) {
      await bridge.saveFixtureWrite(text);
      return { size: text.length, mtimeMs: Date.now() };
    },
  });
  scope.run(() =>
    runInInjectionContext(
      {
        get<T>(id: abstract new (...args: never[]) => T): T {
          const key: object = id;
          if (key === FsService) return fsService as unknown as T;
          if (key === UiConfigService)
            return { get: (_key: string, fallback: unknown) => fallback } as T;
          if (key === UiWorkspaceManagerService) return workspaceFiles as unknown as T;
          if (key === UiEditorService) return files as T;
          throw new Error(`Unexpected dependency ${id.name}`);
        },
      },
      () => {
        files = new UiEditorService();
        workspace = new VscodeWorkspaceCompatService();
      },
    ),
  );
  workspace.registerSaveParticipant((document) =>
    runTextDocumentSaveParticipants(
      workspace,
      document,
      async (command, args, signal) => {
        const id = ++requestId;
        const cancel = () => void bridge.saveFixtureCancel(id);
        const pending = bridge.saveFixtureExecute(id, command, args);
        signal.addEventListener("abort", cancel, { once: true });
        try {
          if (signal.aborted) cancel();
          return await pending;
        } finally {
          signal.removeEventListener("abort", cancel);
        }
      },
      () => scope.active,
    ),
  );
}

export async function open() {
  return (await workspace.openTextDocument(path)).toJSON();
}

export function save() {
  return workspace.getTextDocument(fileOsPath)!.save();
}

export function update(text: string) {
  files.updateContent(workspace.getTextDocument(fileOsPath)!.fsPath, text);
}
