import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { onTestFinished } from "vite-plus/test";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const appNodeModules = fileURLToPath(new URL("../node_modules", import.meta.url));
const sleepArray = new Int32Array(new SharedArrayBuffer(4));

let cachedCliDir: string | undefined;

function sleepSync(ms: number): void {
  Atomics.wait(sleepArray, 0, 0, ms);
}

/**
 * Builds `@harness/pi-coding-agent-cli` at most once per test runner session
 * (shared across Vitest workers via an atomic lock directory keyed by ppid + repo root).
 */
export function ensureBuiltPiCliDir(): string {
  if (cachedCliDir && existsSync(join(cachedCliDir, "cli.js"))) {
    return cachedCliDir;
  }

  const rootHash = createHash("sha256").update(repoRoot).digest("hex").slice(0, 12);
  const baseDir = join(tmpdir(), "harness-pi-cli-test-build", `${process.ppid}-${rootHash}`);
  const outDir = join(baseDir, "dist");
  const cliFile = join(outDir, "cli.js");
  const lockDir = join(baseDir, ".lock");

  if (existsSync(cliFile)) {
    cachedCliDir = outDir;
    return outDir;
  }

  mkdirSync(baseDir, { recursive: true });
  const nodeModulesLink = join(baseDir, "node_modules");
  if (!existsSync(nodeModulesLink)) {
    try {
      symlinkSync(appNodeModules, nodeModulesLink, "junction");
    } catch {
      // Another worker may have created the symlink concurrently.
    }
  }

  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    if (existsSync(cliFile)) {
      cachedCliDir = outDir;
      return outDir;
    }

    let acquired = false;
    try {
      mkdirSync(lockDir);
      acquired = true;
    } catch {
      // Another worker is building; check for stale lock (>120s).
      try {
        if (Date.now() - statSync(lockDir).mtimeMs > 120_000) {
          rmSync(lockDir, { recursive: true, force: true });
        }
      } catch {
        // Lock disappeared between checks.
      }
      sleepSync(50);
      continue;
    }

    if (acquired) {
      const stagingDir = join(baseDir, `staging-${process.pid}-${Date.now()}`);
      try {
        if (!existsSync(cliFile)) {
          execFileSync(
            "pnpm",
            ["--filter", "@harness/pi-coding-agent-cli", "build", "--outDir", stagingDir],
            { cwd: repoRoot },
          );
          if (!existsSync(cliFile)) {
            renameSync(stagingDir, outDir);
          }
        }
        cachedCliDir = outDir;
        return outDir;
      } finally {
        rmSync(stagingDir, { recursive: true, force: true });
        rmSync(lockDir, { recursive: true, force: true });
      }
    }
  }

  throw new Error(`Timed out waiting for @harness/pi-coding-agent-cli test build at ${outDir}`);
}

export function ensureBuiltPiCli(): string {
  const override = process.env.HARNESS_PI_TEST_CLI;
  if (override) return override;
  return join(ensureBuiltPiCliDir(), "cli.js");
}

export function createPiTestDir(
  prefix: string,
  options?: { symlinkNodeModules?: boolean },
): string {
  const artifacts = join(repoRoot, "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const dir = mkdtempSync(join(artifacts, prefix));
  if (options?.symlinkNodeModules !== false) {
    symlinkSync(appNodeModules, join(dir, "node_modules"), "junction");
  }
  return dir;
}

export function usePiTestDir(
  prefix: string,
  options?: { symlinkNodeModules?: boolean },
): string {
  const dir = createPiTestDir(prefix, options);
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
