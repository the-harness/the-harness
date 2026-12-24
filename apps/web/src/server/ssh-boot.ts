import { createHash } from "node:crypto";
import { access, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SshAutoBootConfig } from "@harness/harness-ssh";

let cachedBuilt: Promise<SshAutoBootConfig> | undefined;
let devInFlight: Promise<SshAutoBootConfig> | undefined;

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function readBootFromDir(
  bundleDir: string,
  versionOverride?: string,
): Promise<SshAutoBootConfig> {
  const entries = await readdir(bundleDir);
  const files = entries.filter(
    (name) => name.endsWith(".mjs") && name !== "main.mjs" && name !== "cli.mjs",
  );
  const entry = await readFile(join(bundleDir, "stdio.mjs"));
  const hash = createHash("sha256").update(entry).digest("hex").slice(0, 12);
  const version = versionOverride ?? `dev-${hash}`;
  return {
    version,
    bundleDir,
    files,
    entry: "stdio.mjs",
    installCommand: versionOverride ? process.env.HARNESS_INSTALL_COMMAND : undefined,
  };
}

export function resolveSshBoot(): Promise<SshAutoBootConfig> {
  if (cachedBuilt) return cachedBuilt;
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const versionFile = join(currentDir, "../version.json");

  return (devInFlight ??= (async () => {
    if (await exists(join(currentDir, "stdio.mjs"))) {
      const boot = await readBootFromDir(currentDir);
      cachedBuilt = Promise.resolve(boot);
      return boot;
    }
    if (process.env.NODE_ENV !== "development" && (await exists(versionFile))) {
      const { version } = JSON.parse(await readFile(versionFile, "utf8")) as { version?: string };
      const builtStdioDir = join(currentDir, "../stdio");
      if (await exists(join(builtStdioDir, "stdio.mjs"))) {
        const boot = await readBootFromDir(builtStdioDir, version);
        cachedBuilt = Promise.resolve(boot);
        return boot;
      }
    }
    const stdioDistDir = fileURLToPath(new URL("../../dist/stdio/", import.meta.url));
    const { buildStdioBundle } = await import("../../scripts/build.mjs");
    await buildStdioBundle(stdioDistDir);
    return readBootFromDir(stdioDistDir);
  })().finally(() => {
    devInFlight = undefined;
  }));
}
