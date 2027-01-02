import { expect, test, type Page } from "./component-fixtures.ts";

test.setTimeout(30_000);
test.afterEach(async ({ page }) => {
});
async function open(page: Page, scenario: string) {
  await page.goto(`/tests/mount.html?entry=/tests/contributed-next-ux.fixture.ts&scenario=${scenario}`);
  await expect(page.locator("#app[data-v-app]")).toBeVisible();
}

test("welcome links with tooltip titles remain usable", async ({ page }) => {
  await open(page, "welcome-title");
  const command = page.getByRole("button", { name: "Open workspace" });
  await expect(command).toHaveAttribute("title", "Choose a workspace folder", { timeout: 2500 });
  await command.click();
  await expect(page.locator("output")).toHaveText("Commands executed: 1");
  await expect(page.getByRole("link", { name: "extension guide" })).toHaveAttribute("title", "Read setup instructions");
});

test("pending welcome commands cannot be submitted twice", async ({ page }) => {
  await open(page, "welcome-pending");
  const command = page.getByRole("button", { name: "Create workspace" });
  await command.click();
  await expect(command).toBeDisabled({ timeout: 2500 });
  await expect(page.locator("output")).toHaveText("Commands executed: 1");
  await page.evaluate(async () => (await import("/tests/contributed-next-ux.fixture.ts")).finishWelcomeCommand());
  await expect(command).toBeEnabled();
});

test("contributed tree title and item actions honor command enablement", async ({ page }) => {
  await open(page, "tree-enablement");
  const title = page.getByRole("button", { name: "Refresh preview" });
  const inline = page.getByRole("button", { name: "Inspect resource", exact: true });
  await page.getByRole("treeitem", { name: "Review resource" }).hover();
  await expect(title).toBeDisabled({ timeout: 2500 });
  await expect(inline).toBeDisabled();
  await page.getByRole("treeitem", { name: "Review resource" }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Inspect resource" })).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  await page.evaluate(async () => (await import("/tests/contributed-next-ux.fixture.ts")).allowCommands());
  await expect(title).toBeEnabled();
  await inline.click();
  await expect(page.locator("output")).toHaveText("Commands executed: 1");
});

test("failed contributed webviews show an error and can retry", async ({ page }) => {
  await open(page, "webview-resolve");
  await expect(page.getByRole("alert")).toContainText("The preview connection failed", { timeout: 2500 });
  await page.evaluate(async () => (await import("/tests/contributed-next-ux.fixture.ts")).allowResolution());
  await page.getByRole("button", { name: "Retry opening view" }).click();
  await expect(page.frameLocator("iframe").getByRole("heading", { name: "Preview connected" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("contributed webview title command errors stay visible", async ({ page }) => {
  await open(page, "webview-action");
  await page.getByRole("button", { name: "Refresh preview" }).click();
  await expect(page.getByRole("alert")).toContainText("The extension could not refresh this preview", { timeout: 2500 });
});

test("removed comment threads cannot donate drafts or errors to new threads", async ({ page }) => {
  await open(page, "comments-recycle");
  await page.locator("textarea").fill("Reply for the old review");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "Remove thread" }).click();
  await expect(page.getByText("No comments", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Create new thread" }).click();
  await expect(page.locator("textarea")).toHaveValue("", { timeout: 2500 });
  await expect(page.getByRole("alert")).toHaveCount(0);
});
