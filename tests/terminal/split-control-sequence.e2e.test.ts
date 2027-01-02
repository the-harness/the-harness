import { setTimeout } from "node:timers/promises";
import xtermHeadless from "../../packages/terminal/node_modules/@xterm/headless/lib-headless/xterm-headless.js";
import { expect, it } from "vite-plus/test";
import { TerminalService } from "../../packages/terminal/src/index.ts";

const { Terminal: HeadlessTerminal } = xtermHeadless;

function writeToXterm(term: InstanceType<typeof HeadlessTerminal>, data: string): Promise<void> {
  return new Promise((resolve) => term.write(data, resolve));
}

function readLineText(term: InstanceType<typeof HeadlessTerminal>, row: number): string {
  return term.buffer.active.getLine(row)?.translateToString(true) ?? "";
}

function readCellFgColor(term: InstanceType<typeof HeadlessTerminal>, row: number, col: number): number | undefined {
  const cell = term.buffer.active.getLine(row)?.getCell(col);
  return cell?.getFgColor();
}

it.skipIf(process.platform === "win32")(
  "preserves split CSI sequences across PTY chunks in new subscriber snapshots",
  async () => {
    const service = new TerminalService();
    const firstChunkProcessed = Promise.withResolvers<void>();
    const secondViewerDone = Promise.withResolvers<void>();
    const exited = Promise.withResolvers<number>();

    const firstViewer = new HeadlessTerminal({ cols: 80, rows: 24, allowProposedApi: true });
    const secondViewer = new HeadlessTerminal({ cols: 80, rows: 24, allowProposedApi: true });

    try {
      const { id } = await service.create({
        shell: "/bin/bash",
        args: [
          "-c",
          "stty -echo; printf '\\033[31'; read -r go; printf 'mCOLOR_MARK\\n'; read -r quit",
        ],
      });

      const timeout = setTimeout(5_000, undefined, { ref: false }).then(() => {
        throw new Error("Timed out waiting for split control sequence test");
      });

      let firstData = "";
      let secondPending: Promise<void> = Promise.resolve();

      service.attach(id, {
        onData: (data) => {
          firstData += data;
          void writeToXterm(firstViewer, data).then(() => {
            if (firstData.includes("\x1b[31")) {
              firstChunkProcessed.resolve();
            }
          });
        },
        onExit: exited.resolve,
      });

      await Promise.race([firstChunkProcessed.promise, timeout]);

      const secondAttachment = service.attach(id, {
        onData: (data) => {
          secondPending = secondPending.then(() => writeToXterm(secondViewer, data));
          if (data.includes("COLOR_MARK")) {
            void secondPending.then(() => secondViewerDone.resolve());
          }
        },
      });
      expect(secondAttachment).toBeDefined();
      await writeToXterm(secondViewer, secondAttachment!.snapshot.data);

      service.write(id, "go\n");
      await Promise.race([secondViewerDone.promise, timeout]);

      // Wait for firstViewer to also flush its queued write
      await writeToXterm(firstViewer, "");

      expect(readLineText(firstViewer, 0)).toBe("COLOR_MARK");
      expect(readLineText(secondViewer, 0)).toBe("COLOR_MARK");
      // SGR 31 sets palette index 1 (red)
      expect(readCellFgColor(firstViewer, 0, 0)).toBe(1);
      expect(readCellFgColor(secondViewer, 0, 0)).toBe(1);
      expect(secondViewer.buffer.active.cursorX).toBe(firstViewer.buffer.active.cursorX);
      expect(secondViewer.buffer.active.cursorY).toBe(firstViewer.buffer.active.cursorY);

      service.write(id, "quit\n");
      expect(await Promise.race([exited.promise, timeout])).toBe(0);
    } finally {
      firstViewer.dispose();
      secondViewer.dispose();
      service.dispose();
    }
  },
);
