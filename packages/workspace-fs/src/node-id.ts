import type { OsFsPath } from "@harness/fs";

export function workspaceNodeId(root: OsFsPath, relativePath = ""): string {
  const rootKey = root.key;
  return relativePath ? `entry:${rootKey.length}:${rootKey}:${relativePath}` : `root:${rootKey}`;
}

export function parseWorkspaceNodeId(
  id: string,
): { readonly rootKey: string; readonly relativePath: string } | null {
  if (id.startsWith("root:")) {
    return { rootKey: id.slice("root:".length), relativePath: "" };
  }
  if (id.startsWith("entry:")) {
    const rest = id.slice("entry:".length);
    const sep = rest.indexOf(":");
    if (sep <= 0) return null;
    const len = Number(rest.slice(0, sep));
    if (!Number.isInteger(len) || len < 0) return null;
    const start = sep + 1;
    const end = start + len;
    if (rest.length <= end || rest[end] !== ":") return null;
    return { rootKey: rest.slice(start, end), relativePath: rest.slice(end + 1) };
  }
  return null;
}
