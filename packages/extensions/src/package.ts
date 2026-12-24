import { readFile, realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { OsFsPath, type FsPath } from "@harness/fs";
import { exports as resolveExports } from "resolve.exports";
import { valid } from "semver";
import { z } from "zod";
import type { ExtensionSource } from "./types.ts";

export interface ExtensionPackage<S extends ExtensionSource = ExtensionSource> {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly version: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly iconUrl?: string;
  readonly source: S;
  readonly root: FsPath;
  readonly entry?: FsPath;
}

/** Extensible host loader for an optional package subpath export. */
export interface ExtensionEntryLoader {
  readonly conditions: readonly string[];
  load?(path: FsPath): unknown;
  mount?(id: string, value: unknown, revision: string, root: FsPath): void;
}

export const extensionNamePattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

const manifest = z.object({
  name: z.string().regex(extensionNamePattern),
  displayName: z.string().min(1).optional(),
  version: z.string().refine((version) => valid(version) !== null),
  description: z.string().optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  main: z.string().optional(),
  exports: z.unknown().optional(),
});

function resolveExport(
  manifestPath: string,
  data: z.infer<typeof manifest>,
  subpath: string,
  conditions: readonly string[],
): string {
  const target = resolveExports(data, subpath, { unsafe: true, conditions })?.[0];
  if (!target?.startsWith("./")) {
    throw new Error(`The ${subpath} export must point to a file inside the extension folder.`);
  }
  return fileURLToPath(new URL(target, pathToFileURL(manifestPath)));
}

function resolveEntry(root: string, manifestPath: string, data: z.infer<typeof manifest>): string {
  if (data.exports != null) return resolveExport(manifestPath, data, ".", ["node", "import", "module-sync"]);
  const resolveModule = createRequire(manifestPath).resolve;
  if (data.main) {
    try {
      return resolveModule(resolve(root, data.main));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "MODULE_NOT_FOUND") throw error;
    }
  }
  return resolveModule(join(root, "index"));
}

async function readEntry(root: string, path: string): Promise<string> {
  const entry = await realpath(path);
  const child = relative(root, entry);
  if (!child || child === ".." || child.startsWith(`..${sep}`) || isAbsolute(child)) {
    throw new Error("The package entry must be inside the extension folder.");
  }
  if (!(await stat(entry)).isFile()) {
    throw new Error("The package entry must be a file.");
  }
  return entry;
}

async function readManifest(manifestPath: string): Promise<z.infer<typeof manifest>> {
  const input: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  const parsed = manifest.safeParse(input);
  if (!parsed.success) {
    const fields = parsed.error.issues.map(({ path }) => path.join("."));
    throw new Error(`Invalid extension manifest. Check ${fields.join(", ")} in package.json.`);
  }
  return parsed.data;
}

function requireLocalOsPath(path: FsPath): OsFsPath {
  if (!(path instanceof OsFsPath) || path.executorId !== undefined) {
    throw new Error("Select a local folder on the Harness host.");
  }
  return path;
}

export async function loadExtensionEntries(
  root: FsPath,
  loaders: Readonly<Record<`./${string}`, ExtensionEntryLoader>>,
): Promise<ReadonlyMap<string, unknown>> {
  const localRoot = requireLocalOsPath(root);
  const manifestPath = join(localRoot.path, "package.json");
  const data = await readManifest(manifestPath);
  const entries = new Map<string, unknown>();
  if (typeof data.exports !== "object" || data.exports === null) return entries;
  for (const [subpath, loader] of Object.entries(loaders)) {
    if (!Object.hasOwn(data.exports, subpath)) continue;
    const resolved = await readEntry(localRoot.path, resolveExport(manifestPath, data, subpath, loader.conditions));
    const entryPath = OsFsPath.create({ harnessId: localRoot.harnessId, path: resolved });
    entries.set(subpath, loader.load ? await loader.load(entryPath) : entryPath);
  }
  return entries;
}

export async function readExtensionPackage<S extends ExtensionSource>(
  directory: FsPath,
  source: S,
): Promise<ExtensionPackage<S>> {
  const localDir = requireLocalOsPath(directory);
  const rootPath = await realpath(localDir.path);
  const manifestPath = join(rootPath, "package.json");
  const data = await readManifest(manifestPath);
  const entryPath = await readEntry(rootPath, resolveEntry(rootPath, manifestPath, data));
  return {
    id: data.name,
    name: data.displayName ?? data.name,
    description: data.description,
    version: data.version,
    dependencies: data.dependencies,
    source,
    root: OsFsPath.create({ harnessId: localDir.harnessId, path: rootPath }),
    entry: OsFsPath.create({ harnessId: localDir.harnessId, path: entryPath }),
  };
}
