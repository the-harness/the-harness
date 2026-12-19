import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import type { HarnessId } from "../../packages/harness-identity/src/types.ts";
import type { VariantConstructor } from "../../packages/variants/src/index.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type VariantsModule = typeof import("../../packages/variants/src/index.ts");
type FsModule = typeof import("../../packages/fs/src/index.ts");

let harness: HarnessModules;
let di: DiModule;
let variants: VariantsModule;
let fsMod: FsModule;

const H1 = "h_11111111-1111-1111-1111-111111111111" as HarnessId;

beforeAll(async () => {
  harness = await createHarnessModules();
  [di, variants, fsMod] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<VariantsModule>("/packages/variants/src/index.ts"),
    harness.load<FsModule>("/packages/fs/src/index.ts"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

function makeStubProvider<P extends InstanceType<FsModule["FsPath"]>>(
  type: VariantConstructor<P>,
  overrides: Partial<import("../../packages/fs/src/index.ts").FsProvider<P>> = {},
) {
  return {
    type,
    capabilities: vi.fn(() => ({ read: true, write: true, watch: true, listDir: true })),
    stat: vi.fn(async () => ({ type: "file" as const, size: 1, mtimeMs: 1, writable: true })),
    read: vi.fn(async () => ({
      bytes: new Uint8Array([1]),
      size: 1,
      mtimeMs: 1,
      tooLarge: false,
    })),
    ...overrides,
  };
}

describe("FsService dispatch, specificity, conflicts, and fallback rules", () => {
  it("selects the provider with greatest provider.type inheritance depth regardless of registration order", async () => {
    const scope = di.Scope.createRoot();
    try {
      scope.provideAll([fsMod.FsService]);
      const fs = scope.get(fsMod.FsService);

      const baseProvider = makeStubProvider(fsMod.FsPath, {
        read: vi.fn(async () => ({
          bytes: new Uint8Array([1]),
          size: 1,
          mtimeMs: 1,
          tooLarge: false,
        })),
      });
      const osProvider = makeStubProvider(fsMod.OsFsPath, {
        read: vi.fn(async () => ({
          bytes: new Uint8Array([2]),
          size: 1,
          mtimeMs: 2,
          tooLarge: false,
        })),
      });

      scope.run(() => {
        fs.useProvider(baseProvider);
        fs.useProvider(osProvider);
      });

      const target = fsMod.OsFsPath.create({ harnessId: H1, path: "/a.txt" });
      const res = await fs.read(target);
      expect(res.bytes).toEqual(new Uint8Array([2]));
      expect(osProvider.read).toHaveBeenCalledTimes(1);
      expect(baseProvider.read).not.toHaveBeenCalled();
    } finally {
      scope.dispose();
    }
  });

  it("throws FsUnsupportedError when two providers claim the same path at equal specificity", async () => {
    const scope = di.Scope.createRoot();
    try {
      scope.provideAll([fsMod.FsService]);
      const fs = scope.get(fsMod.FsService);
      const p1 = makeStubProvider(fsMod.OsFsPath);
      const p2 = makeStubProvider(fsMod.OsFsPath);

      scope.run(() => {
        fs.useProvider(p1);
        fs.useProvider(p2);
      });

      const target = fsMod.OsFsPath.create({ harnessId: H1, path: "/dup.txt" });
      const err = await fs.stat(target).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(fsMod.FsError);
      expect((err as InstanceType<FsModule["FsError"]>).reason).toBeInstanceOf(
        fsMod.FsUnsupportedError,
      );
      expect((err as Error).message).toContain("Ambiguous");
      expect(p1.stat).not.toHaveBeenCalled();
      expect(p2.stat).not.toHaveBeenCalled();
    } finally {
      scope.dispose();
    }
  });

  it("never falls back to another provider when the matched provider fails", async () => {
    const scope = di.Scope.createRoot();
    try {
      scope.provideAll([fsMod.FsService]);
      const fs = scope.get(fsMod.FsService);

      const baseProvider = makeStubProvider(fsMod.FsPath);
      const offlineOsProvider = makeStubProvider(fsMod.OsFsPath, {
        stat: vi.fn(async (p) => {
          throw new fsMod.FsError(fsMod.FsOfflineError.create({ path: p }), "Remote target offline");
        }),
      });

      scope.run(() => {
        fs.useProvider(baseProvider);
        fs.useProvider(offlineOsProvider);
      });

      const target = fsMod.OsFsPath.create({
        harnessId: H1,
        path: "/offline.txt",
      });
      const err = await fs.stat(target).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(fsMod.FsError);
      expect((err as InstanceType<FsModule["FsError"]>).reason).toBeInstanceOf(
        fsMod.FsOfflineError,
      );
      expect(baseProvider.stat).not.toHaveBeenCalled();
    } finally {
      scope.dispose();
    }
  });

  it("blocks fallback unknown-subclass paths when allowFallbackForwarding is false, and forwards when true", async () => {
    const fallbackPath = variants.deserializeValue({
      $variants: ["core:fs:path", "plugin:custom:virtual-doc"],
      harnessId: H1,
      basename: "doc.virtual",
      display: "virtual://doc",
    }) as InstanceType<FsModule["FsPath"]>;
    expect(variants.ExtensibleVariants.isFallback(fallbackPath)).toBe(true);

    const serverScope = di.Scope.createRoot();
    try {
      serverScope.provideAll([fsMod.FsService]);
      const serverFs = serverScope.get(fsMod.FsService);
      const catchAll = makeStubProvider(fsMod.FsPath);
      serverScope.run(() => serverFs.useProvider(catchAll));

      const err = await serverFs.stat(fallbackPath).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(fsMod.FsError);
      expect((err as InstanceType<FsModule["FsError"]>).reason).toBeInstanceOf(
        fsMod.FsUnsupportedError,
      );
      expect(catchAll.stat).not.toHaveBeenCalled();
    } finally {
      serverScope.dispose();
    }

    const clientScope = di.Scope.createRoot();
    try {
      clientScope.provideAll([
        di.createDescriptor(fsMod.FsService, { allowFallbackForwarding: true }),
      ]);
      const clientFs = clientScope.get(fsMod.FsService);
      const forwarder = makeStubProvider(fsMod.FsPath, {
        match: (p) => p.harnessId !== undefined,
      });
      clientScope.run(() => clientFs.useProvider(forwarder));

      await expect(clientFs.stat(fallbackPath)).resolves.toMatchObject({ type: "file" });
      expect(forwarder.stat).toHaveBeenCalledWith(fallbackPath, undefined);
    } finally {
      clientScope.dispose();
    }
  });

  it("rejects cross-provider rename with FsCrossTargetError before invoking either provider", async () => {
    const scope = di.Scope.createRoot();
    try {
      scope.provideAll([fsMod.FsService]);
      const fs = scope.get(fsMod.FsService);

      const pA = makeStubProvider(fsMod.OsFsPath, {
        match: (p) => p.path.startsWith("/a/"),
        rename: vi.fn(async (_from, to) => ({ path: to })),
      });
      const pB = makeStubProvider(fsMod.OsFsPath, {
        match: (p) => p.path.startsWith("/b/"),
        rename: vi.fn(async (_from, to) => ({ path: to })),
      });

      scope.run(() => {
        fs.useProvider(pA);
        fs.useProvider(pB);
      });

      const from = fsMod.OsFsPath.create({ harnessId: H1, path: "/a/file.txt" });
      const to = fsMod.OsFsPath.create({ harnessId: H1, path: "/b/file.txt" });
      const err = await fs.rename(from, to).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(fsMod.FsError);
      const reason = (err as InstanceType<FsModule["FsError"]>).reason;
      expect(reason).toBeInstanceOf(fsMod.FsCrossTargetError);
      expect((reason as InstanceType<FsModule["FsCrossTargetError"]>).from.equals(from)).toBe(true);
      expect((reason as InstanceType<FsModule["FsCrossTargetError"]>).to.equals(to)).toBe(true);
      expect(pA.rename).not.toHaveBeenCalled();
      expect(pB.rename).not.toHaveBeenCalled();
    } finally {
      scope.dispose();
    }
  });

  it("merges watch streams across multiple providers cleanly", async () => {
    const scope = di.Scope.createRoot();
    try {
      scope.provideAll([fsMod.FsService]);
      const fs = scope.get(fsMod.FsService);

      const pathA = fsMod.OsFsPath.create({ harnessId: H1, path: "/a/file.txt" });
      const pathB = fsMod.OsFsPath.create({ harnessId: H1, path: "/b/file.txt" });

      const pA = makeStubProvider(fsMod.OsFsPath, {
        match: (p) => p.path.startsWith("/a/"),
        async *watch() {
          yield { type: "change" as const, path: pathA, version: "v1" };
        },
      });
      const pB = makeStubProvider(fsMod.OsFsPath, {
        match: (p) => p.path.startsWith("/b/"),
        async *watch() {
          yield { type: "add" as const, path: pathB, version: "v2" };
        },
      });

      scope.run(() => {
        fs.useProvider(pA);
        fs.useProvider(pB);
      });

      const events: Array<import("../../packages/fs/src/index.ts").FsWatchEvent> = [];
      for await (const event of fs.watch([
        { path: pathA, recursive: false },
        { path: pathB, recursive: false },
      ])) {
        events.push(event);
      }

      expect(events).toHaveLength(2);
      expect(events.map((e) => e.path.display).sort()).toEqual([
        "/a/file.txt",
        "/b/file.txt",
      ]);
    } finally {
      scope.dispose();
    }
  });

  it("delegates write(expectedVersion) directly to provider without an extra capabilities() call", async () => {
    const scope = di.Scope.createRoot();
    try {
      scope.provideAll([fsMod.FsService]);
      const fs = scope.get(fsMod.FsService);

      const capSpy = vi.fn(async () => {
        throw new Error("write() must not call capabilities()");
      });
      const noCasProvider = makeStubProvider(fsMod.OsFsPath, {
        capabilities: capSpy,
        write: vi.fn(async (p, _bytes, opts) => {
          if (opts?.expectedVersion !== undefined) {
            throw new fsMod.FsError(
              fsMod.FsUnsupportedError.create({ path: p }),
              "Conditional writes not supported",
            );
          }
          return { size: 1, mtimeMs: 1 };
        }),
      });
      scope.run(() => fs.useProvider(noCasProvider));

      const target = fsMod.OsFsPath.create({ harnessId: H1, path: "/nocas.txt" });
      const err = await fs
        .write(target, new Uint8Array([1]), { expectedVersion: "v1" })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(fsMod.FsError);
      expect((err as InstanceType<FsModule["FsError"]>).reason).toBeInstanceOf(
        fsMod.FsUnsupportedError,
      );
      expect(capSpy).not.toHaveBeenCalled();

      await expect(fs.write(target, new Uint8Array([1]))).resolves.toMatchObject({ size: 1 });
      expect(capSpy).not.toHaveBeenCalled();
    } finally {
      scope.dispose();
    }
  });
});
