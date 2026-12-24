import * as fs from "node:fs/promises";
import * as path from "node:path";

export interface ExtensionManifest {
  readonly id: string;
  readonly name: string;
  readonly publisher: string;
  readonly version: string;
  readonly extensionPath: string;
  readonly main?: string;
  readonly activationEvents: readonly string[];
  readonly packageJSON?: Record<string, unknown>;
  readonly notebookDisplayNames?: Readonly<Record<string, string>>;
  readonly extensionDependencies?: readonly string[];
  readonly treeViewTitles?: Readonly<Record<string, string>>;
  readonly contributes?: {
    readonly commands?: readonly { readonly command: string; readonly title: string }[];
  };
}

export async function readManifestLabels(extensionDir: string): Promise<Record<string, unknown>> {
  const labels: unknown = JSON.parse(
    await fs.readFile(path.join(extensionDir, "package.nls.json"), "utf8"),
  );
  if (!labels || typeof labels !== "object" || Array.isArray(labels)) {
    throw new TypeError("Expected package.nls.json to contain an object");
  }
  return labels as Record<string, unknown>;
}

export function localizeManifestLabel(value: string, labels: Record<string, unknown>): string {
  if (!value.includes("%")) return value;
  return value.replace(/%([^%]+)%/g, (match, key: string) => {
    if (!Object.hasOwn(labels, key)) return match;
    const label = labels[key];
    if (typeof label === "string") return label;
    if (label && typeof label === "object" && "message" in label && typeof label.message === "string")
      return label.message;
    return match;
  });
}

export function localizeManifestValue(value: unknown, labels: Record<string, unknown>): unknown {
  if (typeof value === "string") return localizeManifestLabel(value, labels);
  if (Array.isArray(value)) return value.map((item) => localizeManifestValue(item, labels));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, localizeManifestValue(child, labels)]),
    );
  return value;
}

export async function readExtensionManifest(
  extensionDir: string,
): Promise<ExtensionManifest | null> {
  const pkgPath = path.join(extensionDir, "package.json");
  try {
    const raw = await fs.readFile(pkgPath, "utf-8");
    const rawPkg = JSON.parse(raw) as Record<string, unknown>;
    const labels = await readManifestLabels(extensionDir).catch(() => ({}));
    const pkg = Object.keys(labels).length
      ? (localizeManifestValue(rawPkg, labels) as Record<string, unknown>)
      : rawPkg;
    const name = typeof pkg.name === "string" ? pkg.name : path.basename(extensionDir);
    const publisher = typeof pkg.publisher === "string" ? pkg.publisher : "local";
    const version = typeof pkg.version === "string" ? pkg.version : "0.0.0";
    const notebookDisplayNames = await readNotebookDisplayNames(extensionDir, rawPkg.contributes);
    const main = typeof pkg.main === "string" ? path.resolve(extensionDir, pkg.main) : undefined;
    const activationEvents = Array.isArray(pkg.activationEvents)
      ? pkg.activationEvents.filter((e): e is string => typeof e === "string")
      : [];
    const contributes =
      typeof pkg.contributes === "object" && pkg.contributes !== null
        ? (pkg.contributes as ExtensionManifest["contributes"])
        : undefined;
    const treeViewTitles = await readTreeViewTitles(
      extensionDir,
      (contributes as { views?: unknown } | undefined)?.views,
    );

    return {
      id: `${publisher}.${name}`,
      name,
      publisher,
      version,
      extensionPath: extensionDir,
      main,
      activationEvents,
      contributes,
      treeViewTitles,
      packageJSON: pkg,
      extensionDependencies: Array.isArray(pkg.extensionDependencies)
        ? pkg.extensionDependencies.filter((id): id is string => typeof id === "string")
        : [],
      notebookDisplayNames,
    };
  } catch {
    return null;
  }
}

async function readTreeViewTitles(extensionDir: string, raw: unknown) {
  if (!raw || typeof raw !== "object") return undefined;
  const views = Object.values(raw).flatMap((group) =>
    Array.isArray(group)
      ? group.filter(
          (view): view is { id: string; name: string } =>
            typeof view?.id === "string" && typeof view.name === "string",
        )
      : [],
  );
  if (!views.length) return undefined;
  const labels = views.some(({ name }) => /^%(.+)%$/.test(name))
    ? await readManifestLabels(extensionDir).catch(() => ({}))
    : {};
  return Object.fromEntries(views.map(({ id, name }) => [id, localizeManifestLabel(name, labels)]));
}

export async function scanExtensionsDir(extensionsDir: string): Promise<ExtensionManifest[]> {
  try {
    const entries = await fs.readdir(extensionsDir, { withFileTypes: true });
    const manifests: ExtensionManifest[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const manifest = await readExtensionManifest(path.join(extensionsDir, entry.name));
      if (manifest) manifests.push(manifest);
    }
    return manifests;
  } catch {
    return [];
  }
}

async function readNotebookDisplayNames(extensionDir: string, contributes: unknown) {
  const notebooks = (contributes as { notebooks?: unknown } | undefined)?.notebooks;
  if (!Array.isArray(notebooks)) return undefined;
  const names = notebooks.flatMap((notebook) => {
    const displayName = notebook?.displayName;
    return typeof displayName === "string" && /^%(.+)%$/.test(displayName) ? [displayName] : [];
  });
  if (!names.length) return undefined;
  const labels = await readManifestLabels(extensionDir).catch(() => ({}));
  return Object.fromEntries(names.map((name) => [name, localizeManifestLabel(name, labels)]));
}
