import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type StorageModule = typeof import("../../packages/ui-storage/src/index.ts");
type SecondarySidebarModule = typeof import("../../packages/ui-secondary-sidebar/src/index.ts");

let harness: HarnessModules;
let di: DiModule;
let storage: StorageModule;
let secondaryMod: SecondarySidebarModule;

const reactivityEntry = resolve(process.cwd(), "apps/web/src/reactivity.ts");

beforeAll(async () => {
  harness = await createHarnessModules({
    aliases: [{ find: /^reactivity$/, replacement: reactivityEntry }],
  });
  [di, storage, secondaryMod] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<StorageModule>("/packages/ui-storage/src/index.ts"),
    harness.load<SecondarySidebarModule>("/packages/ui-secondary-sidebar/src/index.ts"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

const dummyComponent = {} as never;

describe("Sidebar child scope isolation", () => {
  it("isolates per-scope panels without key/scope/when and inherits root panels", () => {
    const root = di.Scope.createRoot({ id: "sidebar-child-test" });
    root.provideAll([storage.UiStorageService, secondaryMod.UiSecondarySidebarService]);

    const rootSidebar = root.get(secondaryMod.UiSecondarySidebarService);
    root.setup(() => {
      rootSidebar.usePanel({
        id: "outline",
        title: "Outline",
        icon: "i-codicon-list-tree",
        component: dummyComponent,
      });
    });

    const wsA = root.createChild({ id: "workspace:ws-a" });
    wsA.provide(rootSidebar.childScope());
    wsA.setup(() => {
      di.inject(secondaryMod.UiSecondarySidebarService).usePanel({
        id: "files",
        title: "Files A",
        icon: "i-codicon-files",
        component: dummyComponent,
      });
    });

    const wsB = root.createChild({ id: "workspace:ws-b" });
    wsB.provide(rootSidebar.childScope());
    wsB.setup(() => {
      const sidebar = di.inject(secondaryMod.UiSecondarySidebarService);
      sidebar.usePanel({
        id: "files",
        title: "Files B",
        icon: "i-codicon-files",
        component: dummyComponent,
      });
      sidebar.usePanel({
        id: "remote-only",
        title: "Remote",
        icon: "i-codicon-remote",
        component: dummyComponent,
      });
    });

    const sidebarA = wsA.get(secondaryMod.UiSecondarySidebarService);
    const sidebarB = wsB.get(secondaryMod.UiSecondarySidebarService);

    expect(rootSidebar.panels().map((panel) => panel.id)).toEqual(["outline"]);
    rootSidebar.open("outline");
    expect(rootSidebar.active.value).toBe("outline");

    sidebarA.open("files");
    expect(sidebarA.active.value).toBe("files");
    expect(sidebarA.panels().map((panel) => [panel.id, panel.title])).toEqual([
      ["outline", "Outline"],
      ["files", "Files A"],
    ]);

    expect(sidebarB.active.value).toBe("files");
    expect(sidebarB.panels().map((panel) => [panel.id, panel.title])).toEqual([
      ["outline", "Outline"],
      ["files", "Files B"],
      ["remote-only", "Remote"],
    ]);

    expect(rootSidebar.active.value).toBe("outline");
    expect(rootSidebar.panels().map((panel) => panel.id)).toEqual(["outline"]);

    wsA.dispose();
    expect(sidebarB.panels().map((panel) => panel.id)).toEqual([
      "outline",
      "files",
      "remote-only",
    ]);

    wsB.dispose();
    expect(rootSidebar.panels().map((panel) => panel.id)).toEqual(["outline"]);
    root.dispose();
  });
});
