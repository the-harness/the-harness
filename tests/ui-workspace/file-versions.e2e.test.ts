import * as fs from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { NodeFsService } from "../../packages/fs-node/src/index.ts";

vi.mock("node:fs/promises", { spy: true });

const enc = new TextEncoder();
const dec = new TextDecoder();

let root: string;
afterEach(async () => {
  vi.mocked(fs.open).mockReset();
  vi.restoreAllMocks();
  if (root) await fs.rm(root, { recursive: true, force: true });
});

async function fixture() {
  const base = join(process.cwd(), "temp", "artifacts");
  await fs.mkdir(base, { recursive: true });
  root = await fs.mkdtemp(join(base, "file-versions-"));
  return new NodeFsService({ overrideId: "fsi_file_versions" });
}

it("reads content and version from the same opened file across atomic replacement", async () => {
  const service = await fixture();
  const target = join(root, "file");
  await fs.writeFile(target, "original");
  await fs.writeFile(join(root, "replacement"), "replacement contents");
  const { open } = await vi.importActual<typeof fs>("node:fs/promises");
  vi.spyOn(fs, "open").mockImplementationOnce(async (...args: Parameters<typeof fs.open>) => {
    const handle = await open(...args);
    await fs.rename(join(root, "replacement"), target);
    return handle;
  });
  const loaded = await service.read(target);
  vi.mocked(fs.open).mockReset();
  vi.restoreAllMocks();
  expect(dec.decode(loaded.bytes)).toBe("original");
  expect(loaded.size).toBe(8);
  await expect(
    service.write(target, enc.encode("stale"), { expectedVersion: loaded.version }),
  ).rejects.toThrow(/modified|conflict/i);
  expect(await fs.readFile(target, "utf8")).toBe("replacement contents");
});

it("accepts only one conditional save and does not recreate a deleted loaded file", async () => {
  const service = await fixture();
  const target = join(root, "file");
  await service.write(target, enc.encode("original"), { create: true, overwrite: false });
  const loaded = await service.read(target);
  const results = await Promise.allSettled([
    service.write(target, enc.encode("first"), { expectedVersion: loaded.version }),
    service.write(target, enc.encode("second"), { expectedVersion: loaded.version }),
  ]);
  expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(["first", "second"]).toContain(await fs.readFile(target, "utf8"));
  const current = await service.read(target);
  await service.delete(target);
  await expect(
    service.write(target, enc.encode("stale"), {
      expectedVersion: current.version,
      create: false,
    }),
  ).rejects.toThrow();
  await expect(fs.stat(target)).rejects.toThrow();
});

it("preserves occupied rename destinations and competing app requests while allowing case changes", async () => {
  const service = await fixture();
  await service.write(join(root, "source"), enc.encode("source"), { create: true, overwrite: false });
  await service.write(join(root, "occupied"), enc.encode("occupied"), { create: true, overwrite: false });
  await expect(
    service.rename(join(root, "source"), join(root, "occupied")),
  ).rejects.toThrow(/exists|EEXIST/i);
  expect(await fs.readFile(join(root, "occupied"), "utf8")).toBe("occupied");
  await service.write(join(root, "other"), enc.encode("other"), { create: true, overwrite: false });
  const results = await Promise.allSettled([
    service.rename(join(root, "source"), join(root, "target")),
    service.rename(join(root, "other"), join(root, "target")),
  ]);
  expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
  const winner = await fs.readFile(join(root, "target"), "utf8");
  expect(["source", "other"]).toContain(winner);
  const loaded = await service.read(join(root, "target"));
  const renamed = await service.rename(join(root, "target"), join(root, "TARGET"), {
    expectedVersion: loaded.version,
  });
  expect(renamed.version).toBeDefined();
  await service.write(join(root, "TARGET"), enc.encode("saved after rename"), {
    expectedVersion: renamed.version,
  });
  expect(await fs.readFile(join(root, "TARGET"), "utf8")).toBe("saved after rename");
  expect((await service.readDir(root)).entries.map((entry) => entry.name)).toContain("TARGET");
  const current = await service.read(join(root, "TARGET"));
  await fs.writeFile(join(root, "TARGET"), "external update");
  await expect(
    service.rename(join(root, "TARGET"), join(root, "next"), {
      expectedVersion: current.version,
    }),
  ).rejects.toThrow(/modified|conflict/i);
  expect(await fs.readFile(join(root, "TARGET"), "utf8")).toBe("external update");
  const external = await service.read(join(root, "TARGET"));
  const { rename } = await vi.importActual<typeof fs>("node:fs/promises");
  vi.spyOn(fs, "rename").mockImplementationOnce(async (from, to) => {
    await rename(from, to);
    await fs.writeFile(to, "changed while renaming");
  });
  const raced = await service.rename(join(root, "TARGET"), join(root, "next"), {
    expectedVersion: external.version,
  });
  expect(raced.version).toBeUndefined();
  await expect(
    service.write(join(root, "next"), enc.encode("stale"), { expectedVersion: external.version }),
  ).rejects.toThrow(/modified|conflict/i);
  expect(await fs.readFile(join(root, "next"), "utf8")).toBe("changed while renaming");
});
