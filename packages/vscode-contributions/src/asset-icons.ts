export interface AssetIconResource {
  readonly contents: string;
  readonly encoding: "utf8" | "base64";
  readonly mimeType: string;
}

export interface AssetIconSnapshot {
  readonly id: string;
  readonly resources: Readonly<Record<string, AssetIconResource>>;
  readonly resolveResourceUrl?: (normalizedPath: string) => string | undefined;
}

export function normalizeContributionPath(path: string): string {
  const result: string[] = [];
  for (const part of path.replaceAll("\\", "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") result.pop();
    else result.push(part);
  }
  return result.join("/");
}

function hashIconKey(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

export function resolveAssetIconPaths(
  snapshot: AssetIconSnapshot,
  icon: unknown,
): { readonly dark?: string; readonly light?: string } | undefined {
  const lookup = (value: unknown): string | undefined => {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    if (!trimmed || /^\$\([^)]+\)$/.test(trimmed) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed))
      return undefined;
    const key = normalizeContributionPath(trimmed);
    return snapshot.resources[key] || snapshot.resolveResourceUrl ? key : undefined;
  };
  if (typeof icon === "string") {
    const key = lookup(icon);
    return key ? { dark: key, light: key } : undefined;
  }
  if (icon && typeof icon === "object") {
    const themed = icon as { light?: unknown; dark?: unknown };
    const dark = lookup(themed.dark);
    const light = lookup(themed.light);
    if (dark || light) return { dark: dark ?? light, light: light ?? dark };
  }
  return undefined;
}

export function resolveExtensionAssetIconClass(
  snapshot: AssetIconSnapshot,
  icon: unknown,
  options: { readonly mask?: boolean } = {},
): string | undefined {
  const paths = resolveAssetIconPaths(snapshot, icon);
  if (!paths) return undefined;
  const mode = options.mask ? "m" : "b";
  return `ext-icon-${hashIconKey(`${snapshot.id}\0${mode}\0${paths.dark ?? ""}\0${paths.light ?? ""}`)}`;
}

export function resourceDataUrl(asset: AssetIconResource): string {
  return `data:${asset.mimeType};${asset.encoding === "base64" ? "base64," + asset.contents : "charset=utf-8," + encodeURIComponent(asset.contents)}`;
}

export function resolveContributionAssetUrl(
  snapshot: AssetIconSnapshot,
  normalizedPath: string,
): string | undefined {
  const inline = snapshot.resources[normalizedPath];
  if (inline) return resourceDataUrl(inline);
  return snapshot.resolveResourceUrl?.(normalizedPath);
}
