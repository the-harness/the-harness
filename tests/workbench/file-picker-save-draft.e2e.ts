import { parseJsonFrame } from "../helpers/transport-frames.ts";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("Save As only displays validation errors for the current draft", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("save-draft");
  await mkdir(root, { recursive: true });
  const rejectedName = "obsolete/name.txt";
  const rejectedSave = Promise.withResolvers<string>();
  const releaseResponse = Promise.withResolvers<void>();
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    let heldResponseId: string | undefined;
    socket.onMessage((raw) => {
      const frame = parseJsonFrame(raw);
      if (
        frame.type === "request" &&
        frame.path === "/rpc/file-picker.resolveSavePath" &&
        frame.body?.directory === root &&
        frame.body.name === rejectedName
      ) {
        heldResponseId = frame.id;
      }
      server.send(raw);
    });
    server.onMessage((raw) => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "response" && frame.id === heldResponseId) {
        rejectedSave.resolve(frame.error);
        void releaseResponse.promise.then(() => socket.send(raw));
        return;
      }
      socket.send(raw);
    });
  });

  try {
    await page.goto("/");
    await expect(page.getByRole("region", { name: "Files", exact: true })).toBeVisible();
    await page.evaluate(async (root) => {
      (await import("/tests/file-picker-save-draft.fixture.ts")).openSavePicker(root);
    }, root);

    const dialog = page.getByRole("dialog", { name: "Save As", exact: true });
    const name = dialog.getByRole("textbox", { name: "File name", exact: true });
    const save = dialog.getByRole("button", { name: "Save", exact: true });
    const error = dialog.getByText("Invalid file name", { exact: true });
    await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
    await name.fill(rejectedName);
    await save.click();
    expect(await rejectedSave.promise).toBe("Invalid file name");

    await name.fill("valid.txt");
    releaseResponse.resolve();
    await expect(save).toBeEnabled();
    await expect(error).toHaveCount(0);

    await name.fill("current/name.txt");
    await save.click();
    await expect(error).toBeVisible();

    await name.fill("valid.txt");
    await save.click();
    await expect(dialog).toHaveCount(0);
    expect(
      await page.evaluate(async () =>
        (await import("/tests/file-picker-save-draft.fixture.ts")).savePickerResult(),
      ),
    ).toBe(join(root, "valid.txt"));
  } finally {
    releaseResponse.resolve();
  }
});
