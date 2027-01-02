import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type StorageModule = typeof import("../../packages/ui-storage/src/index.ts");
type PrimarySidebarModule = typeof import("../../packages/ui-primary-sidebar/src/index.ts");
type SecondarySidebarModule = typeof import("../../packages/ui-secondary-sidebar/src/index.ts");
type ReactivityModule = typeof import("../../apps/web/src/reactivity.ts");

let harness: HarnessModules;
let di: DiModule;
let storage: StorageModule;
let primaryMod: PrimarySidebarModule;
let secondaryMod: SecondarySidebarModule;
let vue: ReactivityModule;

const reactivityEntry = resolve(process.cwd(), "apps/web/src/reactivity.ts");

beforeAll(async () => {
  harness = await createHarnessModules({
    aliases: [{ find: /^reactivity$/, replacement: reactivityEntry }],
  });
  [di, storage, primaryMod, secondaryMod, vue] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<StorageModule>("/packages/ui-storage/src/index.ts"),
    harness.load<PrimarySidebarModule>("/packages/ui-primary-sidebar/src/index.ts"),
    harness.load<SecondarySidebarModule>("/packages/ui-secondary-sidebar/src/index.ts"),
    harness.load<ReactivityModule>("reactivity"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

const dummyComponent = {} as never;

describe("Sidebar reactive visibility (when)", () => {
  it("filters panels, sections, and active view reactively on primary & secondary sidebars", () => {
    const root = di.Scope.createRoot({ id: "sidebar-test" });
    root.provideAll([
      storage.UiStorageService,
      primaryMod.UiPrimarySidebarService,
      secondaryMod.UiSecondarySidebarService,
    ]);

    const primary = root.get(primaryMod.UiPrimarySidebarService);
    const secondary = root.get(secondaryMod.UiSecondarySidebarService);

    const activeWorkspace = vue.shallowRef<string | undefined>("ws-1");
    const activeSession = vue.shallowRef<string | undefined>("sess-1");

    root.setup(() => {
      primary.usePanel({
        id: "sessions",
        title: "Sessions",
        icon: "i-codicon-comment",
        component: dummyComponent,
      });
      primary.usePanel({
        id: "ws-search",
        title: () => `Search (${activeWorkspace.value})`,
        icon: "i-codicon-search",
        component: dummyComponent,
        when: () => activeWorkspace.value === "ws-1",
      });

      secondary.usePanel({
        id: "files",
        title: "Files",
        icon: "i-codicon-files",
        component: dummyComponent,
      });
      secondary.usePanel({
        id: "outline",
        title: "Outline",
        icon: "i-codicon-symbol-class",
        component: dummyComponent,
        when: () => activeSession.value === "sess-1",
      });
    });

    primary.open("sessions");
    primary.open("ws-search");
    expect(primary.active.value).toBe("ws-search");
    expect(primary.panels().map((p) => [p.id, p.title])).toEqual([
      ["sessions", "Sessions"],
      ["ws-search", "Search (ws-1)"],
    ]);

    secondary.open("files");
    secondary.open("outline");
    expect(secondary.active.value).toBe("outline");
    expect(secondary.panels().map((p) => p.id)).toEqual(["files", "outline"]);

    // Switching workspace hides ws-search and falls back to sessions without losing MRU entry.
    activeWorkspace.value = "ws-2";
    expect(primary.panels().map((p) => p.id)).toEqual(["sessions"]);
    expect(primary.active.value).toBe("sessions");

    activeWorkspace.value = "ws-1";
    expect(primary.panels().map((p) => p.id)).toEqual(["sessions", "ws-search"]);
    expect(primary.active.value).toBe("ws-search");

    // Switching session hides outline without losing MRU entry.
    activeSession.value = "sess-2";
    expect(secondary.panels().map((p) => p.id)).toEqual(["files"]);
    expect(secondary.active.value).toBe("files");

    activeSession.value = "sess-1";
    expect(secondary.panels().map((p) => p.id)).toEqual(["files", "outline"]);
    expect(secondary.active.value).toBe("outline");

    root.dispose();
  });
});
