import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { on, once } from "node:events";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vite-plus/test";

const appRoot = new URL("../", import.meta.url);

it("starts the built CLI web server and responds to HTTP requests", async () => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", appRoot));
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "built-cli-web-"));
  try {
    await symlink(
      fileURLToPath(new URL("node_modules/", appRoot)),
      join(root, "node_modules"),
      "junction",
    );
    const dist = join(root, "dist");
    await promisify(execFile)(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        'import { buildWeb } from "./scripts/build.mjs"; await buildWeb(new URL(process.argv[1]));',
        pathToFileURL(dist + "/").href,
      ],
      {
        cwd: fileURLToPath(appRoot),
        env: { ...process.env, NODE_ENV: "production" },
        timeout: 60_000,
      },
    );

    const token = randomUUID();
    const signal = AbortSignal.timeout(20_000);
    const child = spawn(
      process.execPath,
      [join(dist, "server", "cli.mjs"), "web", "--host", "127.0.0.1", "--port", "0", "--data-dir", ":memory:"],
      {
        cwd: root,
        env: {
          ...process.env,
          HARNESS_TOKEN: token,
          HARNESS_ORIGIN: "",
          HARNESS_SECRET_STORAGE_KEY_FILE: "",
          HARNESS_VSCODE_DATA_DIR: join(root, "vscode"),
          HARNESS_VSCODE_EXTENSIONS_DIR: join(root, "extensions"),
          DEEPSEEK_API_KEY: "",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    const closed = once(child, "close");
    try {
      const lines = createInterface({ input: child.stdout });
      let origin: string | undefined;
      for await (const [line] of on(lines, "line", { close: ["close"], signal })) {
        const address = /^Harness listening on (https?:\/\/[^?\s]+)/.exec(String(line))?.[1];
        if (address) {
          origin = new URL(address).origin;
          break;
        }
      }
      expect(stderr).toBe("");
      expect(origin).toBeTruthy();

      const response = await fetch(`${origin}/`, { signal });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("Sign in to Harness");
    } finally {
      child.kill();
      await closed;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);
