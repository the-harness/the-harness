import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vite-plus/test";

test.skipIf(process.platform === "win32")(
  "retiring a stdio worker after a broken input rejects its calls and permits a replacement",
  async () => {
    const fixture = fileURLToPath(
      new URL("./fixtures/harness-stdio-input-failure.ts", import.meta.url),
    );
    const { stdout } = await promisify(execFile)(process.execPath, [fixture], { timeout: 4_000 });
    expect(stdout.trim().split("\n")).toEqual([
      "initial worker replied",
      "request and stream rejected",
      "replacement worker replied",
    ]);
  },
);
