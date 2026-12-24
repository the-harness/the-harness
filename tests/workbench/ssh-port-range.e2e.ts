import { expect, test, screenshot, rejectWrites } from "./integration-settings.fixture.ts";

test("SSH rejects out of range ports before creating a harness", async ({ page }) => {
  const writes = rejectWrites(page, "/rpc/sshHarness.add");
  await page.goto("/");
  await page.getByRole("button", { name: "Manage", exact: true }).press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await settings.getByRole("button", { name: "Harnesses", exact: true }).click();
  await settings.getByRole("button", { name: "Add SSH Harness", exact: true }).click();
  await settings.getByRole("textbox", { name: "SSH Host", exact: true }).fill("user@example.test");
  await settings.getByRole("textbox", { name: "Port", exact: true }).fill("65536");
  await settings.getByRole("button", { name: "Add & Connect", exact: true }).click();
  await expect(page.getByText(/Unexpected invalid submission|Port must/).first()).toBeVisible();
  await screenshot(page, "ssh-port-range");
  expect(writes).toHaveLength(0);
  await expect(page.getByText("Port must be an integer between 1 and 65535", { exact: true })).toBeVisible();
  await settings.getByRole("textbox", { name: "Port", exact: true }).fill("65535");
  await settings.getByRole("button", { name: "Add & Connect", exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
});
