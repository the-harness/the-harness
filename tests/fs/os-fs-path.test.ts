import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { reactive, readonly } from "vue";
import type { HarnessId } from "../../packages/harness-identity/src/types.ts";
import type { FsExecutorId } from "../../packages/fs/src/index.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type VariantsModule = typeof import("../../packages/variants/src/index.ts");
type FsModule = typeof import("../../packages/fs/src/index.ts");

let harness: HarnessModules;
let variants: VariantsModule;
let fsMod: FsModule;

const H1 = "h_11111111-1111-1111-1111-111111111111" as HarnessId;
const H2 = "h_22222222-2222-2222-2222-222222222222" as HarnessId;
const EXEC1 = "ssh:dev-box" as FsExecutorId;
const EXEC2 = "ssh:prod-box" as FsExecutorId;

beforeAll(async () => {
  harness = await createHarnessModules();
  [variants, fsMod] = await Promise.all([
    harness.load<VariantsModule>("/packages/variants/src/index.ts"),
    harness.load<FsModule>("/packages/fs/src/index.ts"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

describe("FsPath & OsFsPath lexical normalization, schema validation, FsCapabilities, and FsErrorReason", () => {
  it("exposes converged FsPath/OsFsPath properties (harnessId/basename/display/key) and auto-detects POSIX paths", () => {
    expect("from" in fsMod.OsFsPath).toBe(false);
    expect("assertValid" in fsMod.OsFsPath).toBe(false);
    expect("resolveHarnessId" in fsMod.FsPath.prototype).toBe(false);
    expect("getName" in fsMod.FsPath.prototype).toBe(false);
    expect("getDisplayPath" in fsMod.FsPath.prototype).toBe(false);
    expect("toKey" in fsMod.FsPath.prototype).toBe(false);
    expect("separator" in fsMod.OsFsPath.prototype).toBe(false);
    expect("isRoot" in fsMod.OsFsPath.prototype).toBe(false);
    expect("parent" in fsMod.OsFsPath.prototype).toBe(false);
    expect("sameTarget" in fsMod.OsFsPath.prototype).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(fsMod.OsFsPath.prototype, "isWithin")).toBe(false);

    const p = fsMod.OsFsPath.create({
      harnessId: H1,
      path: "//repo///./src/main.ts/",
    });
    expect(p.path).toBe("/repo/src/main.ts");
    expect("platform" in p).toBe(false);
    expect(p.basename).toBe("main.ts");
    expect(p.display).toBe("/repo/src/main.ts");
    expect(p.harnessId).toBe(H1);

    // Leading "//server/share" starts with "/" so it normalizes as POSIX
    const doubleSlash = fsMod.OsFsPath.create({ harnessId: H1, path: "//server/share" });
    expect(doubleSlash.path).toBe("/server/share");

    const root = fsMod.OsFsPath.create({ harnessId: H1, path: "///./" });
    expect(root.path).toBe("/");
    expect(root.basename).toBe("/");
    expect(root.join("..").equals(root)).toBe(true);

    for (const bad of [
      "",
      "relative/path.ts",
      "/repo/../escape",
      "/repo/a\0b",
      "\\leading-backslash",
    ]) {
      let caught: unknown;
      try {
        fsMod.OsFsPath.create({ harnessId: H1, path: bad });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(fsMod.FsError);
      expect((caught as InstanceType<FsModule["FsError"]>).reason).toBeInstanceOf(
        fsMod.FsInvalidPathError,
      );
    }
  });

  it("auto-detects and normalizes Windows drive and UNC paths, preserving display case while folding ASCII in key", () => {
    const drive = fsMod.OsFsPath.create({
      harnessId: H1,
      path: "c:/Users//Alice/./Repo/Main.ts/",
    });
    expect(drive.path).toBe("C:\\Users\\Alice\\Repo\\Main.ts");
    expect(drive.basename).toBe("Main.ts");
    expect(drive.display).toBe("C:\\Users\\Alice\\Repo\\Main.ts");

    const driveLower = fsMod.OsFsPath.create({
      harnessId: H1,
      path: "C:\\users\\alice\\repo\\main.ts",
    });
    expect(drive.key).toBe(driveLower.key);
    expect(drive.equals(driveLower)).toBe(true);

    const driveRoot = fsMod.OsFsPath.create({ harnessId: H1, path: "d:/" });
    expect(driveRoot.path).toBe("D:\\");
    expect(driveRoot.basename).toBe("D:\\");
    expect(driveRoot.join("..").equals(driveRoot)).toBe(true);

    // Win32 UNC requires leading "\\"
    const unc = fsMod.OsFsPath.create({
      harnessId: H1,
      path: "\\\\FileServer\\Projects/./App/Index.ts/",
    });
    expect(unc.path).toBe("\\\\FileServer\\Projects\\App\\Index.ts");
    expect(unc.basename).toBe("Index.ts");

    const uncRoot = fsMod.OsFsPath.create({
      harnessId: H1,
      path: "\\\\FileServer\\Projects\\",
    });
    expect(uncRoot.path).toBe("\\\\FileServer\\Projects");
    expect(uncRoot.basename).toBe("\\\\FileServer\\Projects");
    expect(uncRoot.join("..").equals(uncRoot)).toBe(true);

    const uncLower = fsMod.OsFsPath.create({
      harnessId: H1,
      path: "\\\\fileserver\\projects\\app\\index.ts",
    });
    expect(unc.equals(uncLower)).toBe(true);

    for (const bad of [
      "C:",
      "C:relative\\file.ts",
      "\\\\OnlyServer",
      "\\\\\\TripleSlash\\Share",
      "C:\\a\\..\\b",
      "\\\\Srv\\Share\\..\\escape",
    ]) {
      expect(() => fsMod.OsFsPath.create({ harnessId: H1, path: bad })).toThrow(fsMod.FsError);
    }
  });

  it("validates deserialized OsFsPath instances inside OsFsPath.schema() and rejects stale platform/extra fields", () => {
    const schema = fsMod.OsFsPath.schema();
    const created = fsMod.OsFsPath.create({
      harnessId: H1,
      path: "/repo//sub/./file.ts/",
    });
    expect(created.path).toBe("/repo/sub/file.ts");

    const unnormalized = variants.deserializeValue({
      $variants: ["core:fs:path", "core:fs:os"],
      harnessId: H1,
      path: "/repo//unnormalized/",
    });
    expect(unnormalized).toBeInstanceOf(fsMod.OsFsPath);
    expect(schema.safeParse(unnormalized).success).toBe(false);

    const withDotDot = variants.deserializeValue({
      $variants: ["core:fs:path", "core:fs:os"],
      harnessId: H1,
      path: "/repo/../etc/passwd",
    });
    expect(schema.safeParse(withDotDot).success).toBe(false);

    const withStalePlatform = variants.deserializeValue({
      $variants: ["core:fs:path", "core:fs:os"],
      harnessId: H1,
      platform: "posix",
      path: "/repo/ok.ts",
    });
    expect(schema.safeParse(withStalePlatform).success).toBe(false);

    const withExtraField = variants.deserializeValue({
      $variants: ["core:fs:path", "core:fs:os"],
      harnessId: H1,
      path: "/repo/ok.ts",
      smuggled: true,
    });
    expect(schema.safeParse(withExtraField).success).toBe(false);

    const validWire = variants.deserializeValue(variants.serializeValue(created));
    const parsed = schema.safeParse(validWire);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.equals(created)).toBe(true);
    }
  });

  it("supports field-based, computed, and fallback FsPath subclasses plus OsFsPath join()/relativeTo()/isWithin()", () => {
    // 1. Field-based FsPath subclass: create({ basename, display, ... })
    class FieldVirtualPath extends fsMod.FsPath {
      declare readonly docId: string;
      declare readonly basename: string;
      declare readonly display: string;
    }
    variants.variant("test:fs:field-virtual")(FieldVirtualPath);

    const v1 = FieldVirtualPath.create({
      harnessId: H1,
      docId: "d1",
      basename: "doc1.md",
      display: "virtual://d1",
    });
    const v1RoundTrip = variants.deserializeValue(
      variants.serializeValue(v1),
    ) as FieldVirtualPath;
    expect(v1RoundTrip).toBeInstanceOf(FieldVirtualPath);
    expect(v1RoundTrip.harnessId).toBe(H1);
    expect(v1RoundTrip.basename).toBe("doc1.md");
    expect(v1RoundTrip.display).toBe("virtual://d1");
    expect(v1.key).toBe(v1RoundTrip.key);
    expect(v1.equals(v1RoundTrip)).toBe(true);
    expect(v1.relativeTo(v1RoundTrip)).toBe("");
    expect(v1.isWithin(v1RoundTrip)).toBe(true);

    const v2 = FieldVirtualPath.create({
      harnessId: H1,
      docId: "d2",
      basename: "doc2.md",
      display: "virtual://d2",
    });
    expect(v1.relativeTo(v2)).toBeUndefined();
    expect(v1.isWithin(v2)).toBe(false);

    // 2. Computed FsPath<{ basename?: never; display?: never }> subclass
    class ComputedVirtualPath extends fsMod.FsPath<{ basename?: never; display?: never }> {
      declare readonly slug: string;
      override get basename(): string {
        return `${this.slug}.note`;
      }
      override get display(): string {
        return `note://${this.slug}`;
      }
    }
    variants.variant("test:fs:computed-virtual")(ComputedVirtualPath);

    const c1 = ComputedVirtualPath.create({ slug: "alpha" });
    expect(c1.harnessId).toBeUndefined();
    expect(c1.basename).toBe("alpha.note");
    expect(c1.display).toBe("note://alpha");
    const c1Serialized = variants.serializeValue(c1) as Record<string, unknown>;
    expect(c1Serialized).toEqual({
      $variants: ["core:fs:path", "test:fs:computed-virtual"],
      slug: "alpha",
    });
    const c1RoundTrip = variants.deserializeValue(c1Serialized) as ComputedVirtualPath;
    expect(c1.equals(c1RoundTrip)).toBe(true);

    // 3. Fallback unknown FsPath subclass (including computed subclass without wire display/basename)
    const fallbackA = variants.deserializeValue({
      $variants: ["core:fs:path", "plugin:unknown:computed"],
      harnessId: H1,
      id: "x1",
    }) as InstanceType<FsModule["FsPath"]>;
    const fallbackASame = variants.deserializeValue({
      $variants: ["core:fs:path", "plugin:unknown:computed"],
      id: "x1",
      harnessId: H1,
    }) as InstanceType<FsModule["FsPath"]>;
    const fallbackB = variants.deserializeValue({
      $variants: ["core:fs:path", "plugin:unknown:computed"],
      harnessId: H1,
      id: "x2",
    }) as InstanceType<FsModule["FsPath"]>;
    expect(variants.ExtensibleVariants.isFallback(fallbackA)).toBe(true);
    expect(fallbackA.harnessId).toBe(H1);
    expect(fallbackA.key).toBe(fallbackASame.key);
    expect(fallbackA.equals(fallbackASame)).toBe(true);
    expect(fallbackA.equals(fallbackB)).toBe(false);
    expect(fallbackA.relativeTo(fallbackASame)).toBe("");
    expect(fallbackA.isWithin(fallbackB)).toBe(false);

    const posixRoot = fsMod.OsFsPath.create({ harnessId: H1, path: "/repo" });
    const posixFile = posixRoot.join("src", "nested/index.ts");
    expect(posixFile.path).toBe("/repo/src/nested/index.ts");
    expect(posixFile.join("..").path).toBe("/repo/src/nested");
    expect(posixFile.join("..", "..", "other.ts").path).toBe("/repo/src/other.ts");
    expect(posixFile.join("..", "..", "..", "other.ts").path).toBe("/repo/other.ts");
    expect(posixRoot.join("..", "..", "..", "etc").path).toBe("/etc");
    expect(posixRoot.join("..", "..").path).toBe("/");

    expect(posixFile.isWithin(posixRoot)).toBe(true);
    expect(posixFile.relativeTo(posixRoot)).toBe("src/nested/index.ts");
    expect(posixRoot.isWithin(posixRoot)).toBe(true);
    expect(posixRoot.relativeTo(posixRoot)).toBe("");

    // Non-OsFsPath root returns undefined / false
    expect(posixFile.relativeTo(v1)).toBeUndefined();
    expect(posixFile.isWithin(v1)).toBe(false);
    expect(v1.relativeTo(posixRoot)).toBeUndefined();
    expect(v1.isWithin(posixRoot)).toBe(false);

    // Fallback OsFsPath subclass returns undefined / false in relativeTo / isWithin
    const fallbackOs = variants.deserializeValue({
      $variants: ["core:fs:path", "core:fs:os", "plugin:custom:os-sub"],
      harnessId: H1,
      path: "/repo/src/nested/index.ts",
    }) as InstanceType<FsModule["OsFsPath"]>;
    expect(variants.ExtensibleVariants.isFallback(fallbackOs)).toBe(true);
    expect(fallbackOs.relativeTo(posixRoot)).toBeUndefined();
    expect(fallbackOs.isWithin(posixRoot)).toBe(false);
    expect(posixFile.relativeTo(fallbackOs)).toBeUndefined();

    const sibling = fsMod.OsFsPath.create({ harnessId: H1, path: "/repo2/a.ts" });
    expect(sibling.isWithin(posixRoot)).toBe(false);
    expect(sibling.relativeTo(posixRoot)).toBeUndefined();

    const posixUpper = fsMod.OsFsPath.create({ harnessId: H1, path: "/Repo/a.ts" });
    expect(posixUpper.isWithin(posixRoot)).toBe(false);
    expect(posixUpper.key).not.toBe(
      fsMod.OsFsPath.create({ harnessId: H1, path: "/repo/a.ts" }).key,
    );

    const otherHarness = fsMod.OsFsPath.create({
      harnessId: H2,
      path: "/repo/src/nested/index.ts",
    });
    const execPath = fsMod.OsFsPath.create({
      harnessId: H1,
      executorId: EXEC1,
      path: "/repo/src/nested/index.ts",
    });
    const exec2Path = fsMod.OsFsPath.create({
      harnessId: H1,
      executorId: EXEC2,
      path: "/repo/src/nested/index.ts",
    });
    expect(otherHarness.isWithin(posixRoot)).toBe(false);
    expect(execPath.isWithin(posixRoot)).toBe(false);
    expect(execPath.isWithin(exec2Path)).toBe(false);
    expect(
      new Set([posixFile.key, otherHarness.key, execPath.key, exec2Path.key]).size,
    ).toBe(4);

    const winRoot = fsMod.OsFsPath.create({ harnessId: H1, path: "C:\\Repo" });
    const winFile = winRoot.join("src/Sub", "App.ts");
    expect(winFile.path).toBe("C:\\Repo\\src\\Sub\\App.ts");
    const winRootLower = fsMod.OsFsPath.create({ harnessId: H1, path: "c:\\repo" });
    expect(winFile.isWithin(winRootLower)).toBe(true);
    expect(winFile.relativeTo(winRootLower)).toBe("src/Sub/App.ts");
    expect(winRoot.join("..", "..", "Windows").path).toBe("C:\\Windows");

    // Cross-platform (POSIX vs Win32) returns undefined / false
    expect(winFile.relativeTo(posixRoot)).toBeUndefined();
    expect(winFile.isWithin(posixRoot)).toBe(false);
    expect(posixFile.relativeTo(winRoot)).toBeUndefined();

    const uncRoot = fsMod.OsFsPath.create({ harnessId: H1, path: "\\\\Srv\\Share" });
    const uncChild = uncRoot.join("dir", "file.txt");
    expect(uncChild.relativeTo(uncRoot)).toBe("dir/file.txt");
    expect(uncChild.isWithin(uncRoot)).toBe(true);
    expect(uncChild.join("..", "..", "..").path).toBe("\\\\Srv\\Share");
  });

  it("validates plain 4-field FsCapabilitiesSchema and round-trips FsErrorReason over stream framing", () => {
    const parsed = fsMod.FsCapabilitiesSchema.parse({
      read: true,
      write: false,
      watch: true,
      listDir: true,
    });
    expect(parsed).toEqual({ read: true, write: false, watch: true, listDir: true });

    // Thin FsError carries only reason (no path/code) and round-trips through stream error framing
    const p = fsMod.OsFsPath.create({ harnessId: H1, path: "/big.bin" });
    const err = new fsMod.FsError(
      fsMod.FsTooLargeError.create({ path: p, size: 5000, maxBytes: 1024 }),
      "File exceeds limit",
    );
    expect("path" in err).toBe(false);
    expect("code" in err).toBe(false);
    expect(err.reason).toBeInstanceOf(fsMod.FsTooLargeError);

    const encoded = fsMod.encodeFsStreamError(err);
    const decoded = fsMod.decodeFsStreamError(encoded);
    expect(decoded).toBeInstanceOf(fsMod.FsError);
    expect(decoded!.message).toBe("File exceeds limit");
    expect(decoded!.reason).toBeInstanceOf(fsMod.FsTooLargeError);
    const reason = decoded!.reason as InstanceType<FsModule["FsTooLargeError"]>;
    expect(reason.size).toBe(5000);
    expect(reason.maxBytes).toBe(1024);
    expect(reason.path.equals(p)).toBe(true);
  });

  it("lazy-memoizes OsFsPath key and basename with non-enumerable symbols safely across Vue Proxy and serialization", () => {
    const posix = fsMod.OsFsPath.create({
      harnessId: H1,
      executorId: EXEC1,
      path: "/repo/src/index.ts",
    });
    const win = fsMod.OsFsPath.create({
      harnessId: H1,
      path: "C:\\Users\\Alice\\App.ts",
    });

    const reactivePosix = reactive(posix);
    const readonlyWin = readonly(win);

    // Access key/basename through Vue reactive & readonly proxies and direct instances
    expect(reactivePosix.basename).toBe("index.ts");
    expect(reactivePosix.key).toBe(posix.key);
    expect(posix.basename).toBe("index.ts");
    expect(readonlyWin.basename).toBe("App.ts");
    expect(readonlyWin.key).toBe(win.key);
    expect(win.basename).toBe("App.ts");

    // Non-enumerable symbol caches must not leak into Object.keys, Object.entries, schema, or serialization
    expect(Object.keys(posix)).toEqual(["harnessId", "executorId", "path"]);
    expect(Object.keys(win)).toEqual(["harnessId", "path"]);
    expect(Object.entries(posix)).toEqual([
      ["harnessId", H1],
      ["executorId", EXEC1],
      ["path", "/repo/src/index.ts"],
    ]);
    expect(variants.serializeValue(posix)).toEqual({
      $variants: ["core:fs:path", "core:fs:os"],
      harnessId: H1,
      executorId: EXEC1,
      path: "/repo/src/index.ts",
    });
    expect(variants.serializeValue(reactivePosix)).toEqual({
      $variants: ["core:fs:path", "core:fs:os"],
      harnessId: H1,
      executorId: EXEC1,
      path: "/repo/src/index.ts",
    });
    expect(fsMod.OsFsPath.schema().safeParse(posix).success).toBe(true);
    expect(fsMod.OsFsPath.schema().safeParse(win).success).toBe(true);

    // Frozen OsFsPath instances still compute key/basename safely without throwing
    const frozen = Object.freeze(fsMod.OsFsPath.create({ harnessId: H1, path: "/frozen/file.ts" }));
    expect(frozen.basename).toBe("file.ts");
    expect(frozen.key).toBe(fsMod.OsFsPath.create({ harnessId: H1, path: "/frozen/file.ts" }).key);
  });
});
