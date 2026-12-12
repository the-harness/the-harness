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
    const { WorkspaceFsService } = await modules.load<
      typeof import("../../packages/workspace-fs/src/index.ts")
    >("/packages/workspace-fs/src/index.ts");
    const service = new WorkspaceFsService();
    const workspace = path.join(directory, "workspace");
    const neighbor = path.join(directory, "workspace-neighbor");
    await mkdir(workspace);
    await mkdir(neighbor);
    const file = path.join(workspace, "draft.txt");
    const neighborFile = path.join(neighbor, "draft.txt");
    await writeFile(file, "initial");
    await writeFile(neighborFile, "neighbor");

    const root = path.parse(file).root;
    const relative = path.relative(root, file);
    expect(service.resolveSafePath(root).relative).toBe("");
    expect((await service.readFile(root, relative)).content).toBe("initial");
    await service.writeFile(root, relative, "updated");
    expect(await readFile(file, "utf8")).toBe("updated");

    expect(service.resolveSafePath(workspace, "..draft.txt").relative).toBe("..draft.txt");
    const neighborPath = path.relative(workspace, neighborFile);
    await expect(service.readFile(workspace, neighborPath)).rejects.toThrow(
      "Path escapes workspace root",
    );
    expect(await readFile(neighborFile, "utf8")).toBe("neighbor");
  } finally {
    await modules.close();
    await rm(directory, { recursive: true, force: true });
  }
});
