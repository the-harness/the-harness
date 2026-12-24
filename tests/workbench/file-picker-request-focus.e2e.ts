import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "./fixtures.ts";

const fixture = "/tests/file-picker-live-request.fixture.ts";

async function holdInitialListing(page: Page) {
  const reply = Promise.withResolvers<() => void>();
  await page.routeWebSocket("**/api/transport/ws", socket => {
    const server = socket.connectToServer();
    let listingId: string | undefined;
    socket.onMessage(message => {
      const frame = JSON.parse(String(message));
      if (frame.type === "request" && frame.route === "rpc:file-picker.list") listingId ??= frame.id;
      server.send(message);
    });
    server.onMessage(message => {
      const frame = JSON.parse(String(message));
      if (frame.type === "response" && frame.id === listingId) {
        reply.resolve(() => socket.send(message));
        return;
      }
      socket.send(message);
    });
  });
  return { reply: reply.promise };
}

async function directory() {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  await mkdir(artifacts, { recursive: true });
  const directory = await mkdtemp(join(artifacts, "picker-live-request-"));
  await writeFile(join(directory, "match-file.txt"), "Match\n");
  await writeFile(join(directory, "other-file.txt"), "Other\n");
  return directory;
}

async function open(page: Page, directory: string) {
  await page.goto("/tests/file-picker-live-request.fixture.html");
  await page.evaluate(async ({ fixture, directory }) => (await import(fixture)).configure(directory), { fixture, directory });
  await page.getByRole("button", { name: "Open picker", exact: true }).click();
}

async function shot(page: Page, name: string) {
  if (process.env.HARNESS_UX_EVIDENCE) await page.screenshot({ path: `${process.env.HARNESS_UX_EVIDENCE}/${name}.png` });
}

test("a delayed initial listing updates filtered entries without replacing the path draft or cursor", async ({ page }) => {
  const root = await directory();
  try {
    const { reply: held } = await holdInitialListing(page);
    await open(page, root);
    const release = await held;
    const dialog = page.getByRole("dialog", { name: "Open", exact: true });
    const path = dialog.getByRole("combobox", { name: "Path", exact: true });
    await path.fill("match");
    await path.press("Home");
    release();
    await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
    await shot(page, "pending-filtered-list");
    await expect(path).toHaveValue("match");
    await expect(path).toHaveJSProperty("selectionStart", 0);
    await expect(path).toHaveJSProperty("selectionEnd", 0);
    await expect(dialog.getByRole("option", { name: "match-file.txt", exact: true })).toBeVisible();
    await expect(dialog.getByRole("option", { name: "other-file.txt", exact: true })).toHaveCount(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("replacing an open picker request focuses and selects the Save As filename", async ({ page }) => {
  const root = await directory();
  try {
    const { reply: held } = await holdInitialListing(page);
    await open(page, root);
    const release = await held;
    await page.evaluate(async fixture => (await import(fixture)).replaceWithSave(), fixture);
    const dialog = page.getByRole("dialog", { name: "Save As", exact: true });
    const name = dialog.getByRole("textbox", { name: "File name", exact: true });
    await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
    await shot(page, "replacement-save-focus");
    await expect(name).toBeFocused();
    await expect(name).toHaveJSProperty("selectionStart", 0);
    await expect(name).toHaveJSProperty("selectionEnd", 10);
    release();
    await expect(name).toBeFocused();
    await page.keyboard.insertText("corrected.txt");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByLabel("Save result", { exact: true })).toHaveText(join(root, "corrected.txt"));
    await expect(page.getByLabel("Open result", { exact: true })).toHaveText("Canceled");
    await expect(page.getByRole("button", { name: "Open picker", exact: true })).toBeFocused();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("canceling a caller settles its pending picker and ignores a later directory response", async ({ page }) => {
  const root = await directory();
  try {
    const { reply: held } = await holdInitialListing(page);
    await open(page, root);
    const release = await held;
    await page.evaluate(async fixture => (await import(fixture)).cancelCaller(), fixture);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    release();
    await expect(page.getByLabel("Open result", { exact: true })).toHaveText("Canceled");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an invalid initial directory falls back without replacing an edited filter", async ({ page }) => {
  const root = await directory();
  try {
    const { reply: held } = await holdInitialListing(page);
    await open(page, join(root, "missing-directory"));
    const release = await held;
    const dialog = page.getByRole("dialog", { name: "Open", exact: true });
    const path = dialog.getByRole("combobox", { name: "Path", exact: true });
    await path.fill("unmatched-directory-filter");
    release();
    await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
    await expect(path).toHaveValue("unmatched-directory-filter");
    await path.fill("");
    await dialog.getByRole("banner").click();
    await expect(dialog.getByRole("navigation", { name: "Path breadcrumbs", exact: true })
      .getByRole("button", { name: "~", exact: true })).toBeVisible();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
