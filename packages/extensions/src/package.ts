import { readFile, realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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
  readonly root: string;
  readonly entry?: string;
}

/** Extensible host loader for an optional package subpath export. */
export interface ExtensionEntryLoader {
  readonly conditions: readonly string[];
  load?(path: string): unknown;
  mount?(id: string, value: unknown, revision: string, root: string): void;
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

export async function loadExtensionEntries(
  root: string,
  loaders: Readonly<Record<`./${string}`, ExtensionEntryLoader>>,
): Promise<ReadonlyMap<string, unknown>> {
  const manifestPath = join(root, "package.json");
  const data = await readManifest(manifestPath);
  const entries = new Map<string, unknown>();
  if (typeof data.exports !== "object" || data.exports === null) return entries;
  for (const [subpath, loader] of Object.entries(loaders)) {
    if (!Object.hasOwn(data.exports, subpath)) continue;
    const path = await readEntry(root, resolveExport(manifestPath, data, subpath, loader.conditions));
    entries.set(subpath, loader.load ? await loader.load(path) : path);
  }
  return entries;
}

export async function readExtensionPackage<S extends ExtensionSource>(
  directory: string,
  source: S,
): Promise<ExtensionPackage<S>> {
  if (typeof directory !== "string" || !isAbsolute(directory)) {
    throw new Error("Select an absolute folder on the Harness host.");
  }
  const root = await realpath(directory);
  const manifestPath = join(root, "package.json");
  const data = await readManifest(manifestPath);
  const entry = await readEntry(root, resolveEntry(root, manifestPath, data));
  return {
    id: data.name,
    name: data.displayName ?? data.name,
    description: data.description,
    version: data.version,
    dependencies: data.dependencies,
    source,
    root,
    entry,
  };
}
