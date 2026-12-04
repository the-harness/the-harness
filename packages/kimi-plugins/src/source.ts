import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { findKimiManifestPath, parseKimiPluginManifest } from "./manifest.ts";
import type { KimiPluginManifest } from "./types.ts";

const execFileAsync = promisify(execFile);

function resolveGithubZipUrl(rawUrl: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if (parsed.hostname !== "github.com") return undefined;
  const parts = parsed.pathname.replace(/^\//, "").replace(/\.git$/, "").split("/").filter(Boolean);
  if (parts.length < 2) return undefined;
  const [owner, repo, kind, ...rest] = parts;
  if (!owner || !repo) return undefined;
  if (!kind) {
    return `https://codeload.github.com/${owner}/${repo}/zip/HEAD`;
  }
  if (kind === "tree" && rest.length > 0) {
    return `https://codeload.github.com/${owner}/${repo}/zip/refs/heads/${rest.join("/")}`;
  }
  if (kind === "releases" && rest[0] === "tag" && rest.length > 1) {
    return `https://codeload.github.com/${owner}/${repo}/zip/refs/tags/${rest.slice(1).join("/")}`;
  }
  if (kind === "commit" && rest[0]) {
    return `https://codeload.github.com/${owner}/${repo}/zip/${rest[0]}`;
  }
  return undefined;
}

async function findExtractedPluginRoot(dir: string): Promise<string> {
  if (await findKimiManifestPath(dir)) return dir;
  const entries = (await readdir(dir, { withFileTypes: true })).filter(
    (entry) => entry.isDirectory() && !entry.name.startsWith("."),
  );
  if (entries.length === 1) {
    const candidate = join(dir, entries[0]!.name);
    if (await findKimiManifestPath(candidate)) return candidate;
  }
  throw new Error("Archive does not contain kimi.plugin.json or .kimi-plugin/plugin.json.");
}

async function downloadAndExtractZip(
  url: string,
  tempRoot: string,
  expectedSha256?: string,
): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to download plugin archive (${response.status} ${response.statusText}).`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (expectedSha256) {
    const actual = createHash("sha256").update(buffer).digest("hex");
    if (actual.toLowerCase() !== expectedSha256.toLowerCase()) {
      throw new Error(`Plugin archive SHA-256 mismatch (expected ${expectedSha256}, got ${actual}).`);
    }
  }
  const zipPath = join(tempRoot, "plugin.zip");
  const extractDir = join(tempRoot, "extracted");
  await mkdir(extractDir, { recursive: true });
  await writeFile(zipPath, buffer);
  await execFileAsync("unzip", ["-q", zipPath, "-d", extractDir]);
  return findExtractedPluginRoot(extractDir);
}

export interface StagedKimiPlugin {
  readonly root: string;
  readonly manifest: KimiPluginManifest;
}

export async function stageKimiPlugin(
  location: string,
  managedRoot: string,
  expectedSha256?: string,
): Promise<StagedKimiPlugin> {
  const trimmed = location.trim();
  if (!trimmed) throw new Error("Plugin location is required.");

  await mkdir(managedRoot, { recursive: true });
  const tempRoot = await mkdtemp(join(tmpdir(), "kimi-plugin-"));
  try {
    let sourceDir: string;
    if (/^https?:\/\//i.test(trimmed)) {
      const zipUrl = resolveGithubZipUrl(trimmed) ?? trimmed;
      sourceDir = await downloadAndExtractZip(zipUrl, tempRoot, expectedSha256);
    } else {
      const localPath = resolve(trimmed);
      const info = await stat(localPath);
      if (!info.isDirectory()) {
        throw new Error(`Plugin path is not a directory: ${localPath}`);
      }
      sourceDir = localPath;
    }

    const manifest = await parseKimiPluginManifest(sourceDir);
    const targetDir = join(managedRoot, manifest.id);
    await rm(targetDir, { recursive: true, force: true });
    await cp(sourceDir, targetDir, { recursive: true, force: true });
    const stagedManifest = await parseKimiPluginManifest(targetDir);
    return { root: stagedManifest.root, manifest: stagedManifest };
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}
