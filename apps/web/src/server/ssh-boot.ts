import { createHash } from "node:crypto";
import { access, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SshAutoBootConfig } from "@harness/harness-ssh";

let cached: Promise<SshAutoBootConfig> | undefined;

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function readBootFromDir(bundleDir: string): Promise<SshAutoBootConfig> {
  const entries = await readdir(bundleDir);
  const files = entries.filter((name) => name.endsWith(".mjs") && name !== "main.mjs");
  const entry = await readFile(join(bundleDir, "stdio.mjs"));
  const version = createHash("sha256").update(entry).digest("hex").slice(0, 12);
  return { version, bundleDir, files, entry: "stdio.mjs" };
}

export function resolveSshBoot(): Promise<SshAutoBootConfig> {
  return (cached ??= (async () => {
    const currentDir = dirname(fileURLToPath(import.meta.url));
    if (await exists(join(currentDir, "stdio.mjs"))) {
      return readBootFromDir(currentDir);
    }
    const stdioDistDir = fileURLToPath(new URL("../../dist/stdio/", import.meta.url));
    if (!(await exists(join(stdioDistDir, "stdio.mjs")))) {
      const { buildStdioBundle } = await import("../../scripts/build.mjs");
      await buildStdioBundle(stdioDistDir);
    }
    return readBootFromDir(stdioDistDir);
  })().catch((err) => {
    cached = undefined;
    throw err;
  }));
}
