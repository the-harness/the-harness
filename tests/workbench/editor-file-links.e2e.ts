import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { test, expect } from "./fixtures.ts";

test("following an editor file link opens its target in the workbench", async ({ page }) => {
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "editor-file-links-"));
  const source = join(root, "source.txt");
  const target = join(root, "target.txt");
  await writeFile(source, "target\n");
  await writeFile(target, "Opened through a file link\n");
  try {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible();
    await page.evaluate(async ({ root, source, target }) => {
      const fixture = await import("/tests/editor-file-links.fixture.ts");
      fixture.register(target);
      await fixture.open(root, source);
    }, { root, source, target });
    await expect(page.locator(".monaco-editor").filter({ visible: true }).last()).toContainText("target");
    let point = { x: 0, y: 0 };
    await page.keyboard.down(process.platform === "darwin" ? "Meta" : "Control");
    await expect(async () => {
      point = await page.evaluate(async () =>
        (await import("/tests/editor-file-links.fixture.ts")).linkPoint(),
      );
      await page.mouse.move(0, 0);
      await page.mouse.move(point.x, point.y);
      await expect(page.getByText("Follow link", { exact: true })).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 5_000 });
    await page.mouse.click(point.x, point.y);
    await page.keyboard.up(process.platform === "darwin" ? "Meta" : "Control");
    await expect.poll(() => page.evaluate(async () =>
      (await import("/tests/editor-file-links.fixture.ts")).activePath(),
    )).toBe(target);
    await expect(page.locator(".monaco-editor").filter({ visible: true }).last()).toContainText("Opened through a file link");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("missing links notify without moving focus and outside links never reach workspace reads", async ({ page }) => {
  page.setDefaultTimeout(5000);
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "editor-link-boundaries-"));
  const workspace = join(root, "workspace");
  const source = join(workspace, "source.txt");
  const missing = join(workspace, "missing.txt");
  const outside = join(root, "outside-only.txt");
  await mkdir(workspace);
  await writeFile(source, "missing\noutside\n");
  await writeFile(outside, "Outside workspace sentinel\n");
  const reads: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("websocket", (socket) => socket.on("framesent", ({ payload }) => {
    const text = payload.toString();
    if (text.includes("workspace.readFile")) reads.push(text);
  }));
  const follow = async (lineNumber: number) => {
    await page.keyboard.down(process.platform === "darwin" ? "Meta" : "Control");
    try {
      let point = { x: 0, y: 0 };
      await expect(async () => {
        point = await page.evaluate(async (line) =>
          (await import("/tests/editor-file-links.fixture.ts")).linkPoint(line), lineNumber,
        );
        await page.mouse.move(0, 0);
        await page.mouse.move(point.x, point.y);
        await expect(page.getByText("Follow link", { exact: true })).toBeVisible({ timeout: 1000 });
      }).toPass({ timeout: 5000 });
      await page.mouse.click(point.x, point.y);
    } finally {
      await page.keyboard.up(process.platform === "darwin" ? "Meta" : "Control");
    }
  };
  try {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible();
    await page.evaluate(async ({ workspace, source, missing, outside }) => {
      const fixture = await import("/tests/editor-file-links.fixture.ts");
      fixture.registerBoundaries(missing, outside);
      await fixture.open(workspace, source);
    }, { workspace, source, missing, outside });
    await expect(page.locator(".file-editor-view .view-lines:visible")).toContainText("outside");
    await follow(1);
    await expect(page.locator(".ui-notification-message").filter({ hasText: missing })).toContainText(/ENOENT|no such file|not found/i);
    await expect(page.getByRole("tab", { name: "source.txt", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tab", { name: "missing.txt", exact: true })).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Editor content", exact: true })).toBeFocused();
    expect(existsSync(missing)).toBe(false);
    expect(reads.some((read) => read.includes("missing.txt"))).toBe(true);
    await page.getByRole("tab", { name: "source.txt", exact: true }).click();
    await page.locator(".file-editor-view .view-lines:visible").click();
    const before = await page.evaluate(async () => (await import("/tests/editor-file-links.fixture.ts")).documents());
    reads.length = 0;
    await follow(2);
    await expect(page.getByRole("tab", { name: "source.txt", exact: true })).toHaveAttribute("aria-selected", "true");
    expect(await page.evaluate(async () => (await import("/tests/editor-file-links.fixture.ts")).documents())).toEqual(before);
    expect(reads.some((read) => read.includes("outside-only.txt"))).toBe(false);
    expect(errors).toEqual([]);
    await expect(page.getByText("Outside workspace sentinel", { exact: false })).toHaveCount(0);
    expect(readFileSync(source, "utf8")).toBe("missing\noutside\n");
    expect(readFileSync(outside, "utf8")).toBe("Outside workspace sentinel\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
