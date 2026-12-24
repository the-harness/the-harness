import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type FsModule = typeof import("../../packages/fs/src/index.ts");
type FilePickerModule = typeof import("../../packages/ui-file-picker/src/service.ts");
type RpcModule = typeof import("../../packages/rpc/src/index.ts");
type TransportModule = typeof import("../../packages/transport/src/index.ts");
type VariantsModule = typeof import("../../packages/variants/src/index.ts");

let harness: HarnessModules;
let di: DiModule;
let fsMod: FsModule;
let filePicker: FilePickerModule;
let rpc: RpcModule;
let transport: TransportModule;
let variants: VariantsModule;
let FakeTransport: new (controller: FakeController) => InstanceType<TransportModule["TransportClient"]>;

interface FakeController {
  requests: Array<{ path: string; body: unknown }>;
  handler: (path: string, body: unknown) => unknown;
}

beforeAll(async () => {
  harness = await createHarnessModules();
  [di, fsMod, filePicker, rpc, transport, variants] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<FsModule>("/packages/fs/src/index.ts"),
    harness.load<FilePickerModule>("/packages/ui-file-picker/src/service.ts"),
    harness.load<RpcModule>("/packages/rpc/src/index.ts"),
    harness.load<TransportModule>("/packages/transport/src/index.ts"),
    harness.load<VariantsModule>("/packages/variants/src/index.ts"),
  ]);

  FakeTransport = class extends transport.TransportClient {
    private readonly controller: FakeController;
    constructor(controller: FakeController) {
      super();
      this.controller = controller;
    }

    override async call(path: string, options?: TransportModule["TransportCallOptions"]): Promise<string> {
      const payload = typeof options?.body === "string" ? options.body : undefined;
      const body = payload === undefined ? undefined : JSON.parse(payload);
      this.controller.requests.push({ path, body });
      return JSON.stringify(this.controller.handler(path, body));
    }

    override async *stream(): AsyncIterable<string> {}
  };
});

afterAll(async () => {
  await harness.close();
});

function createService() {
  const controller: FakeController = { requests: [], handler: () => undefined };
  const scope = di.Scope.createRoot();
  scope.provideAll([
    [transport.TransportClient, di.createDescriptor(FakeTransport, controller)],
    rpc.RpcClientService,
    filePicker.UiFilePickerService,
  ]);
  return {
    scope,
    fake: controller,
    service: scope.get(filePicker.UiFilePickerService),
  };
}

describe("ui file picker", () => {
  it("opens a file session with defaults and resolves its selection", async () => {
    const { scope, service } = createService();
    const picked = fsMod.OsFsPath.create({
      harnessId: "h_test" as never,
      path: "/tmp/a.txt",
    });
    try {
      const pending = service.pickFile();
      expect(service.activeSession.value).toMatchObject({
        mode: "file",
        title: "Select File",
        confirmLabel: "Select File",
      });

      service.activeSession.value!.resolve(picked);
      expect(await pending).toBe(picked);
      expect(service.activeSession.value).toBeNull();
    } finally {
      scope.dispose();
    }
  });

  it("uses folder defaults and honours explicit labels", async () => {
    const { scope, service } = createService();
    const pickedDir = fsMod.OsFsPath.create({
      harnessId: "h_test" as never,
      path: "/tmp",
    });
    try {
      const folder = service.pickFolder();
      expect(service.activeSession.value).toMatchObject({
        mode: "directory",
        title: "Select Folder",
        confirmLabel: "Select Folder",
      });
      service.activeSession.value!.resolve(pickedDir);
      expect(await folder).toBe(pickedDir);

      const custom = service.pick({
        title: "Choose",
        initialPath: "/tmp/start",
        confirmLabel: "Use it",
      });
      expect(service.activeSession.value).toMatchObject({
        mode: "file",
        title: "Choose",
        initialPath: "/tmp/start",
        confirmLabel: "Use it",
      });
      service.activeSession.value!.resolve(undefined);
      expect(await custom).toBeUndefined();
    } finally {
      scope.dispose();
    }
  });

  it("cancels the previous session when a new pick starts", async () => {
    const { scope, service } = createService();
    const secondDir = fsMod.OsFsPath.create({
      harnessId: "h_test" as never,
      path: "/second",
    });
    try {
      const first = service.pickFile();
      const second = service.pickFolder();
      expect(await first).toBeUndefined();
      expect(service.activeSession.value?.mode).toBe("directory");

      service.activeSession.value!.resolve(secondDir);
      expect(await second).toBe(secondDir);
      expect(service.activeSession.value).toBeNull();
    } finally {
      scope.dispose();
    }
  });

  it("round-trips list and createDirectory through the rpc contract", async () => {
    const { scope, service, fake } = createService();
    const osPath = (p: string) =>
      fsMod.OsFsPath.create({ harnessId: "h_test" as never, path: p });
    fake.handler = (path, body) => {
      if (path.endsWith("file-picker.list")) {
        expect(body).toEqual({ path: "/x", includeFiles: false });
        return variants.serializeValue({
          path: osPath("/x"),
          parent: null,
          home: osPath("/home"),
          separator: "/",
          entries: [{ name: "a", path: osPath("/x/a"), type: "file" }],
          truncated: false,
        });
      }
      expect(path.endsWith("file-picker.createDirectory")).toBe(true);
      expect(body).toEqual({ parentPath: "/x", name: "new" });
      return variants.serializeValue({ path: osPath("/x/new") });
    };
    try {
      const listing = await service.list({ path: "/x", includeFiles: false });
      expect(listing.entries).toHaveLength(1);
      expect(listing.entries[0]!.name).toBe("a");
      expect(listing.entries[0]!.path.equals(osPath("/x/a"))).toBe(true);
      expect(listing.entries[0]!.type).toBe("file");
      expect(listing.parent).toBeNull();

      const created = await service.createDirectory("/x", "new");
      expect(created.equals(osPath("/x/new"))).toBe(true);
      expect(fake.requests.map((request) => request.path)).toEqual([
        "rpc:file-picker.list",
        "rpc:file-picker.createDirectory",
      ]);
    } finally {
      scope.dispose();
    }
  });

  it("routes resolveSavePath through custom backend or custom session rpc instead of default rpc", async () => {
    const { scope, service, fake } = createService();
    const osPath = (p: string, harnessId = "h_remote") =>
      fsMod.OsFsPath.create({ harnessId: harnessId as never, path: p });
    fake.handler = () => {
      throw new Error("Default RPC should not be called");
    };
    try {
      const backendCalls: Array<{ directory: string; name: string }> = [];
      const pendingWithBackend = service.pickSavePath({
        backend: {
          list: async () => ({
            path: osPath("/remote"),
            parent: null,
            home: osPath("/remote"),
            separator: "/",
            entries: [],
            truncated: false,
          }),
          createDirectory: async () => osPath("/remote/dir"),
          resolveSavePath: async (directory, name) => {
            backendCalls.push({ directory, name });
            return { path: osPath(`${directory}/${name}`), exists: true };
          },
        },
      });
      const resolved = await service.resolveSavePath("/remote", "out.txt");
      expect(resolved.exists).toBe(true);
      expect(resolved.path.equals(osPath("/remote/out.txt"))).toBe(true);
      expect(backendCalls).toEqual([{ directory: "/remote", name: "out.txt" }]);
      expect(fake.requests).toHaveLength(0);
      service.activeSession.value!.resolve(undefined);
      expect(await pendingWithBackend).toBeUndefined();

      const pendingUnsupported = service.pickSavePath({
        backend: {
          list: async () => ({
            path: osPath("/remote"),
            parent: null,
            home: osPath("/remote"),
            separator: "/",
            entries: [],
            truncated: false,
          }),
          createDirectory: async () => osPath("/remote/dir"),
        },
      });
      await expect(service.resolveSavePath("/remote", "out.txt")).rejects.toThrow(
        /not supported/,
      );
      expect(fake.requests).toHaveLength(0);
      service.activeSession.value!.resolve(undefined);
      expect(await pendingUnsupported).toBeUndefined();
    } finally {
      scope.dispose();
    }
  });
});
