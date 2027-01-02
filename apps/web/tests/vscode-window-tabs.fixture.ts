import { FsService, OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { UiNotificationService } from "@harness/ui-notifications";
import { Scope, CurrentScope } from "@harness/di";
import { runInInjectionContext } from "../../../packages/di/src/instantiation.ts";
import { UiEditorService, FileEditorTabDescriptor } from "@harness/ui-editor";
import { createMockFsService } from "./fs-fixture-helper.ts";
import { UiConfigService } from "@harness/config/ui";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { VscodeWorkspaceCompatService } from "@harness/vscode-workspace-compat";
import { createDockview } from "dockview-vue";
import { nextTick, ref } from "vue";

export async function observeWindowTabs() {
  const scope = Scope.createRoot();
  const container = document.createElement("div");
  container.style.cssText = "width:800px;height:500px";
  document.body.appendChild(container);
  const dock = createDockview(container, {
    createComponent: () => ({ element: document.createElement("div"), init() {} }),
  });
  dock.layout(800, 500);
  const rootOsPath = OsFsPath.create({
    harnessId: "local" as HarnessId,
    path: "/fixture",
  });
  const fsService = createMockFsService("/fixture", {
    readFile: async () => ({ content: "saved", size: 5, mtimeMs: 1 }),
  });
  let tabs: UiTabsService, editor: UiEditorService;
  const resolver = {
    get<T>(id: abstract new (...args: any[]) => T): T {
      const key: object = id;
      if (key === FsService) return fsService as unknown as T;
      if (key === UiNotificationService) return new UiNotificationService() as T;
      if (key === CurrentScope) return scope as T;
      if (key === UiStorageService) return { use: () => ({ positions: {} }) } as T;
      if (key === UiTabsService) return tabs as T;
      if (key === UiEditorService) return editor as T;
      if (key === UiConfigService)
        return { get: (_key: string, fallback: unknown) => fallback } as T;
      if (key === VscodeWorkspaceCompatService)
        return { toUri: (p: OsFsPath) => ({ toJSON: () => ({ scheme: "file", authority: "", path: p.path, query: "", fragment: "" }) }) } as T;
      if (key === UiWorkspaceManagerService)
        return {
          activeRoots: ref([rootOsPath]),
          onFileChange: () => () => {},
          getRoot: () => ({ refreshDir() {} }),
        } as T;
      throw new Error(`Unexpected fixture dependency: ${id.name}`);
    },
  };
  const compat = scope.run(() =>
    runInInjectionContext(resolver, () => {
      tabs = new UiTabsService();
      editor = new UiEditorService();
      tabs.attach(dock);
      return new VscodeWindowCompatService();
    }),
  );
  const flush = async () => {
    await Promise.resolve();
    await nextTick();
  };
  const events: number[][] = [];
  compat.tabGroups.onDidChangeTabs((event) =>
    events.push([event.opened.length, event.changed.length, event.closed.length]),
  );
  try {
    const source = await editor!.openDocument(rootOsPath.join("first.ts"), { preview: true });
    const first = tabs!.open(
      FileEditorTabDescriptor.create({
        documentId: source.id,
        path: source.path,
        name: source.name,
      }),
    );
    await flush();
    const group = compat.tabGroups.activeTabGroup;
    const tab = group.activeTab!;
    const preview = tab.isPreview;
    editor!.updateContent(source.path, "changed");
    await flush();
    const dirty = tab.isDirty && !tab.isPreview;
    const originalGroupId = compat.tabGroupsSnapshot.value.groups[0]!.id;
    const otherGroupId = tabs!.splitGroup(originalGroupId, "right")!;
    tabs!.move(first.tabId, otherGroupId);
    await flush();
    const moved = compat.tabGroups.all.some(
      (candidate) => candidate.activeTab === tab && candidate !== group,
    );
    const cancelled = await compat.tabGroups.close(tab);
    await flush();
    const remained = tabs!.get(first.tabId) !== undefined && tab.isDirty;
    const accepted = await compat.tabGroups.close(tab);
    await flush();
    return {
      preview,
      dirty,
      moved,
      cancelled,
      remained,
      accepted,
      removed: !tabs!.get(first.tabId),
      path: (tab.input as { uri: { path: string } }).uri.path,
      events,
      state: compat.windowState.value,
    };
  } finally {
    dock.dispose();
    scope.dispose();
    container.remove();
  }
}
