import { expect, test } from "@playwright/test";

test("a new conversation can be created and lists the server's slash commands", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Search commands", exact: true })
    .fill(">New conversation");
  await page.keyboard.press("Enter");
  const tree = page
    .getByRole("region", { name: "Conversations", exact: true })
    .getByRole("tree", { name: "Conversations", exact: true });
  await expect(tree.getByRole("treeitem", { name: /^New conversation\b/, selected: true })).toBeVisible();

  await page.getByRole("textbox", { name: "Message Harness", exact: true }).fill("/");
  const menu = page.getByRole("listbox", { name: "Slash commands", exact: true });
  for (const name of ["/new", "/model", "/title"]) {
    await expect(menu.getByRole("option", { name: new RegExp(`^${name}\\b`) })).toBeVisible();
  }
  expect(errors.filter((text) => text.includes("unknown service"))).toEqual([]);
});
