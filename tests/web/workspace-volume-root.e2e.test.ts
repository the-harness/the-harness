import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("reads and saves workspace files under a filesystem root", async () => {
  const artifacts = path.join(process.cwd(), "temp", "artifacts");
  await mkdir(artifacts, { recursive: true });
  const directory = await mkdtemp(path.join(artifacts, "workspace-volume-root-"));
  const modules = await createHarnessModules();
  try {
    const [fsMod, fsNode] = await Promise.all([
      modules.load<typeof import("../../packages/fs/src/index.ts")>("/packages/fs/src/index.ts"),
      modules.load<typeof import("../../packages/fs-node/src/index.ts")>(
        "/packages/fs-node/src/index.ts",
      ),
    ]);
    const service = new fsNode.NodeFsService({ overrideId: "fsi_volume_root" });
    const workspace = path.join(directory, "workspace");
    const neighbor = path.join(directory, "workspace-neighbor");
    await mkdir(workspace);
    await mkdir(neighbor);
    const file = path.join(workspace, "draft.txt");
    const neighborFile = path.join(neighbor, "draft.txt");
    await writeFile(file, "initial");
    await writeFile(neighborFile, "neighbor");

    const harnessId = "h_volume_root" as never;
    const rootStr = path.parse(file).root;
    const rootOs = fsMod.OsFsPath.create({ harnessId, path: rootStr });
    const fileOs = fsMod.OsFsPath.create({ harnessId, path: file });
    const workspaceOs = fsMod.OsFsPath.create({ harnessId, path: workspace });
    const neighborOs = fsMod.OsFsPath.create({ harnessId, path: neighborFile });

    expect(rootOs.relativeTo(rootOs)).toBe("");
    const relative = fileOs.relativeTo(rootOs)!;
    const resolvedFromRoot = rootOs.join(relative);
    expect(new TextDecoder().decode((await service.read(resolvedFromRoot.path)).bytes)).toBe(
      "initial",
    );
    await service.write(resolvedFromRoot.path, new TextEncoder().encode("updated"), {
      overwrite: true,
    });
    expect(await readFile(file, "utf8")).toBe("updated");

    expect(workspaceOs.join("..draft.txt").relativeTo(workspaceOs)).toBe("..draft.txt");
    expect(neighborOs.isWithin(workspaceOs)).toBe(false);
    expect(neighborOs.relativeTo(workspaceOs)).toBeUndefined();
    expect(await readFile(neighborFile, "utf8")).toBe("neighbor");
  } finally {
    await modules.close();
    await rm(directory, { recursive: true, force: true });
  }
});
