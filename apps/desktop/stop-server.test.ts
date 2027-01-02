import { spawn } from "node:child_process";
import { expect, it } from "vite-plus/test";
import { stopChildProcess } from "./stop-server.mjs";

it("force-kills a child process with SIGKILL if it ignores SIGTERM", async () => {
  const child = spawn(
    process.execPath,
    ["-e", 'process.on("SIGTERM", () => {}); process.stdout.write("ready\\n"); setInterval(() => {}, 1000);'],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.stdout.once("data", () => resolve());
  });

  await stopChildProcess(child, 50);
  const signal = await new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve(child.signalCode);
      return;
    }
    child.once("exit", (_code, sig) => resolve(sig));
  });
  expect(signal).toBe("SIGKILL");
});
