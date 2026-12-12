import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

async function editServer(page: Page) {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "MCP Servers", exact: true }).click();
  await page.getByRole("button", { name: "Add Server", exact: true }).click();
  const form = page.locator(".mcp-form");
  const name = `Focus probe ${Date.now()}`;
  await form.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await form.getByRole("textbox", { name: "Command", exact: true }).fill("node");
  await form.getByRole("switch", { name: "Enabled", exact: true }).click();
  await form.getByRole("button", { name: "Add Server", exact: true }).click();
  await expect(form).toHaveCount(0);
  await page.locator(".mcp-item").filter({ hasText: name }).getByRole("button", { name: "Edit server", exact: true }).click();
  return form;
}

async function capture(page: Page, name: string) {
  if (process.env.MCP_CONFIRM_SCREENSHOT_DIR) {
    await page.screenshot({ path: `${process.env.MCP_CONFIRM_SCREENSHOT_DIR}/${name}.png`, animations: "disabled" });
  }
}

test("MCP deletion confirmation focuses Keep", async ({ page }) => {
  const form = await editServer(page);
  await form.getByRole("button", { name: "Delete", exact: true }).press("Enter");
  const keep = form.getByRole("button", { name: "Keep", exact: true });
  await expect(keep).toBeVisible();
  await capture(page, "confirm");
  await expect(keep).toBeFocused();
});

test("keeping an MCP server restores the Delete button focus", async ({ page }) => {
  const form = await editServer(page);
  await form.getByRole("button", { name: "Delete", exact: true }).click();
  await form.getByRole("button", { name: "Keep", exact: true }).click();
  await capture(page, "keep");
  await expect(form.getByRole("button", { name: "Delete", exact: true })).toBeFocused();
});
