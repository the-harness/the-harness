import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundleEsm } from "@harness/bundler";
import type { SshAutoBootConfig } from "@harness/harness-ssh";

let cachedBoot: Promise<SshAutoBootConfig> | undefined;

export function resolveExecutorBoot(): Promise<SshAutoBootConfig> {
  return (cachedBoot ??= (async () => {
    const stdioEntry = fileURLToPath(import.meta.resolve("@harness/executor-stdio"));
    const entrySource = `
      import { serveExecutorStdio } from ${JSON.stringify(stdioEntry)};
      const runtime = await serveExecutorStdio({ scopeId: "executor" });
      process.on("SIGTERM", () => {
        runtime.dispose();
        process.exit(0);
      });
    `;
    const bundleDir = join(tmpdir(), "harness-executor-boot");
    await mkdir(bundleDir, { recursive: true });
    const entryPath = join(bundleDir, "entry.ts");
    await writeFile(entryPath, entrySource, "utf8");

    const bundle = await bundleEsm({ entry: entryPath, platform: "node" });
    const files: string[] = [];
    for (const [name, asset] of Object.entries(bundle.assets)) {
      await writeFile(join(bundleDir, name), asset.code);
      files.push(name);
    }
    const entryBytes = await readFile(join(bundleDir, bundle.entry));
    const version = createHash("sha256").update(entryBytes).digest("hex").slice(0, 12);
    return {
      version: `exec-${version}`,
      bundleDir,
      files,
      entry: bundle.entry,
    };
  })().catch((err) => {
    cachedBoot = undefined;
    throw err;
  }));
}
