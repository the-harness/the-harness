import { expect, test } from "./fixtures.ts";
import { observeTerminalTransport, openWorkbenchTerminals } from "./terminal-transport.ts";

test("a running terminal tab shows the exit state when its shell exits", async ({
  page,
  request,
  server,
}) => {
  const title = `Terminal exit ${crypto.randomUUID()}`;
  const terminals = await openWorkbenchTerminals(server, request);
  const { id } = await terminals.create({ title, shell: "/bin/sh", args: ["-s"] });
  const statusFrames: unknown[] = [];
  const pageErrors: string[] = [];
  const socketErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  observeTerminalTransport(page, {
    socketError: (error) => socketErrors.push(error),
    event(terminalId, frame) {
      if (terminalId !== id) return;
      if (frame.type === "snapshot") {
        const { id, exited, exitCode } = frame.info;
        statusFrames.push({ type: frame.type, info: { id, exited, exitCode } });
      } else if (frame.type === "exit") {
        statusFrames.push({ type: frame.type, exitCode: frame.exitCode });
      }
    },
  });

  try {
    await page.goto("/tests/mount.html?entry=/tests/ui-terminal-panel.fixture.ts");
    const tab = page.getByRole("button", { name: title });
    const exited = tab.getByText("exited", { exact: true });
    await expect(tab).toBeVisible();
    await expect(exited).toHaveCount(0);
    await expect
      .poll(() => statusFrames, { message: "The browser receives the running PTY snapshot" })
      .toContainEqual({ type: "snapshot", info: { id, exited: false, exitCode: null } });

    expect(await terminals.write(id, "exit 7\n")).toBe(true);
    await expect
      .poll(
        async () => (await terminals.list()).find((item) => item.id === id),
        { message: "The server records the real shell's exit" },
      )
      .toMatchObject({ exited: true, exitCode: 7 });
    await expect
      .poll(() => statusFrames, { message: "The browser receives the PTY exit frame" })
      .toContainEqual({ type: "exit", exitCode: 7 });
    await expect(exited, "The terminal tab renders the received exit state").toBeVisible();
  } catch (error) {
    await test.info().attach("terminal exit diagnostics", {
      body: JSON.stringify({ statusFrames, pageErrors, socketErrors }),
      contentType: "application/json",
    });
    throw error;
  } finally {
    try {
      await terminals.kill(id);
    } finally {
      terminals.close();
    }
  }
});
