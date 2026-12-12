import { expect, test } from "./fixtures.ts";

for (const target of ["initial path", "file name"] as const) {
  test(`file picker keeps ${target} focus while its initial directory loads`, async ({ page }) => {
    const release = Promise.withResolvers<void>();
    let requested = false;
    await page.routeWebSocket("**/api/transport/ws", (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((raw) => {
        const frame = JSON.parse(raw.toString());
        if (frame.type === "request" && frame.path === "/rpc/file-picker.list" && !requested) {
          requested = true;
          void release.promise.then(() => server.send(raw));
        } else server.send(raw);
      });
    });
    await page.goto("/");
    const createWorkspace = page
      .getByRole("toolbar", { name: "Conversations actions" })
      .getByRole("button", { name: "Create workspace", exact: true });
    if (target === "file name") {
      await expect(createWorkspace).toBeVisible();
      await page.evaluate(async (directory) =>
        (await import("/tests/file-picker-save-draft.fixture.ts")).openSavePicker(directory),
        process.cwd(),
      );
    } else {
      await createWorkspace.click();
    }
    const dialog = page.getByRole("dialog", {
      name: target === "file name" ? "Save As" : "Create Workspace",
      exact: true,
    });
    const path = dialog.getByRole("combobox", { name: "Path", exact: true });
    const input = target === "file name"
      ? dialog.getByRole("textbox", { name: "File name", exact: true })
      : path;
    try {
      await expect.poll(() => requested).toBe(true);
      await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "true");
      if (target === "file name") {
        await page.keyboard.press("ControlOrMeta+l");
        await expect(path).toBeFocused();
        await input.fill("Keep editing");
      }
      await expect(input).toBeFocused();
      release.resolve();
      await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
      await expect(input).toBeFocused();
      if (target === "file name") {
        await page.keyboard.type(" here");
        await expect(input).toHaveValue("Keep editing here");
      }
    } finally {
      release.resolve();
    }
  });
}
