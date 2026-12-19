import { setTimeout } from "node:timers/promises";
import { expect, it } from "vite-plus/test";
import { TerminalService, type TerminalAttachment } from "../../packages/terminal/src/index.ts";

it.skipIf(process.platform === "win32")(
  "includes output queued by a real PTY in new subscriber snapshots",
  async () => {
    const service = new TerminalService();
    const ready = Promise.withResolvers<void>();
    const attached = Promise.withResolvers<void>();
    const finalOutput = Promise.withResolvers<void>();
    const exited = Promise.withResolvers<number>();
    try {
      const { id } = await service.create({
        shell: "/bin/bash",
        args: [
          "-c",
          "stty -echo; printf 'PTY_READY\\n'; read -r start; printf 'QUEUED_OUTPUT\\n'; " +
            "read -r finish; printf 'FINAL_OUTPUT\\n'; read -r quit",
        ],
      });
      const timeout = setTimeout(3_000, undefined, { ref: false }).then(() => {
        throw new Error("Timed out waiting for the terminal");
      });
      let firstOutput = "";
      let closed = 0;
      let removedOutput = "";
      let reentrantOutput = "";
      let nextOutput = "";
      let removed: TerminalAttachment | undefined;
      let reentrant: TerminalAttachment | undefined;
      let next: TerminalAttachment | undefined;
      service.attach(id, {
        onData: (data) => {
          firstOutput += data;
          if (firstOutput.includes("PTY_READY")) ready.resolve();
          if (!firstOutput.includes("QUEUED_OUTPUT") || reentrant) return;

          removed?.detach();
          reentrant = service.attach(id, {
            onData: (data) => {
              reentrantOutput += data;
            },
          });
          queueMicrotask(() => {
            next = service.attach(id, {
              onData: (data) => {
                nextOutput += data;
                if (nextOutput.includes("FINAL_OUTPUT")) finalOutput.resolve();
              },
            });
            attached.resolve();
          });
        },
        onExit: exited.resolve,
        onClose: () => closed++,
      });
      removed = service.attach(id, {
        onData: (data) => {
          removedOutput += data;
        },
      });

      await Promise.race([ready.promise, timeout]);
      service.write(id, "start\n");
      await Promise.race([attached.promise, timeout]);
      expect(reentrant?.snapshot.data).toContain("QUEUED_OUTPUT");
      expect(next?.snapshot.data).toContain("QUEUED_OUTPUT");
      expect(removedOutput).not.toContain("QUEUED_OUTPUT");
      expect(reentrantOutput + nextOutput).not.toContain("QUEUED_OUTPUT");

      service.write(id, "finish\n");
      await Promise.race([finalOutput.promise, timeout]);
      expect(reentrantOutput).toContain("FINAL_OUTPUT");
      expect(nextOutput).toContain("FINAL_OUTPUT");
      service.write(id, "quit\n");
      expect(await Promise.race([exited.promise, timeout])).toBe(0);
      expect(service.kill(id)).toBe(true);
      expect(closed).toBe(1);
    } finally {
      service.dispose();
    }
  },
);
