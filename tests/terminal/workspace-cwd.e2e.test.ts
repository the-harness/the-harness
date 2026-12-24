import { brand } from "@harness/brand";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ref } from "reactivity";
import { expect, it } from "vite-plus/test";
import type { TransportCallOptions } from "../../packages/transport/src/index.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("defaults new and default terminals to the active local workspace folder, falling back for remote workspaces", async () => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const workspaceDir = realpathSync(mkdtempSync(join(artifacts, "terminal-ws-cwd-")));
  const explicitDir = realpathSync(mkdtempSync(join(artifacts, "terminal-explicit-cwd-")));

  const harness = await createHarnessModules();
  const [di, fsMod, backend, ui, rpc, stream, transport, uiWorkspace] = await Promise.all([
    harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
    harness.load<typeof import("../../packages/fs/src/index.ts")>("/packages/fs/src/index.ts"),
    harness.load<typeof import("../../packages/terminal/src/index.ts")>("/packages/terminal/src/index.ts"),
    harness.load<typeof import("../../packages/terminal/src/ui/index.ts")>("/packages/terminal/src/ui/index.ts"),
    harness.load<typeof import("../../packages/rpc/src/index.ts")>("/packages/rpc/src/index.ts"),
    harness.load<typeof import("../../packages/stream/src/index.ts")>("/packages/stream/src/index.ts"),
    harness.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
    harness.load<typeof import("../../packages/ui-workspace/src/index.ts")>("/packages/ui-workspace/src/index.ts"),
  ]);

  const service = new backend.TerminalService();
  const requests: Array<{ route: string; body: unknown }> = [];
  class BackendTransport extends transport.TransportClient {
    async *stream(): AsyncIterable<string> {}
    async call(route: string, options?: TransportCallOptions) {
      const body = options?.body ? JSON.parse(options.body as string) : undefined;
      requests.push({ route, body });
      if (route === "rpc:terminal.ensureDefault") {
        return JSON.stringify(await service.ensureDefault(body));
      }
      if (route === "rpc:terminal.create") {
        return JSON.stringify(await service.create(body));
      }
      throw new Error("Unexpected request: " + route);
    }
  }

  const localFolder = fsMod.OsFsPath.create({
    harnessId: "local" as never,
    path: workspaceDir,
  });
  const remoteFolder = fsMod.OsFsPath.create({
    harnessId: "ssh-1" as never,
    path: "/remote/only/path",
  });
  const localWorkspace = {
    id: brand<WorkspaceId>("ws-local"),
    name: "local",
    executors: [{ folders: [localFolder] }],
  };
  const remoteWorkspace = {
    id: brand<WorkspaceId>("ws-remote"),
    name: "remote",
    executors: [{ folders: [remoteFolder] }],
  };
  const currentWorkspace = ref<typeof localWorkspace | undefined>(localWorkspace);
  const activeRoots = ref([localFolder]);
  const workspaces = ref([localWorkspace, remoteWorkspace]);

  class StubUiWorkspaceService {
    readonly currentWorkspace = currentWorkspace;
    readonly activeRoots = activeRoots;
    readonly workspaces = workspaces;
    getRemoteInfo(id: WorkspaceId) {
      return id === "ws-remote" ? { harnessId: "ssh-1", name: "ssh" } : undefined;
    }
  }
  Object.setPrototypeOf(StubUiWorkspaceService.prototype, uiWorkspace.UiWorkspaceManagerService.prototype);
  Object.setPrototypeOf(StubUiWorkspaceService, uiWorkspace.UiWorkspaceManagerService);

  const scope = di.Scope.createRoot();
  try {
    scope.provide(transport.TransportClient, BackendTransport);
    scope.provide(uiWorkspace.UiWorkspaceManagerService, StubUiWorkspaceService as never);
    scope.provideAll([rpc.RpcClientService, stream.StreamClientService, ui.UiTerminalService]);
    await scope.ready();

    const terminal = scope.get(ui.UiTerminalService);

    await terminal.ensureDefaultTerminal();
    expect(terminal.terminals).toHaveLength(1);
    expect(terminal.terminals[0]!.cwd).toBe(workspaceDir);

    const implicit = await terminal.create({ shell: "/bin/sh", args: ["-c", "sleep 30"] });
    expect(implicit?.cwd).toBe(workspaceDir);

    const explicit = await terminal.create({
      cwd: explicitDir,
      shell: "/bin/sh",
      args: ["-c", "sleep 30"],
    });
    expect(explicit?.cwd).toBe(explicitDir);

    // Switching to a remote workspace must not pass a remote path to local PTY creation.
    currentWorkspace.value = remoteWorkspace;
    activeRoots.value = [remoteFolder];
    const remoteFallback = await terminal.create({ shell: "/bin/sh", args: ["-c", "sleep 30"] });
    expect(remoteFallback?.cwd).toBe(process.cwd());
    expect(requests.at(-1)).toEqual({
      route: "rpc:terminal.create",
      body: { shell: "/bin/sh", args: ["-c", "sleep 30"] },
    });
  } finally {
    scope.dispose();
    service.dispose();
    await harness.close();
    rmSync(workspaceDir, { recursive: true, force: true });
    rmSync(explicitDir, { recursive: true, force: true });
  }
}, 30_000);
