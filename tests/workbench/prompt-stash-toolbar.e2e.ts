import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("the prompt stash toolbar handles the active session without attribute warnings", async ({
  page,
}) => {
  const warnings: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("Extraneous non-props attributes (session-id)")) {
      warnings.push(message.text().split("\n")[1] ?? message.text());
    }
  });
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("treeitem", { name: "New session", exact: true }).click();
  await expect(page.getByRole("heading", { name: "New conversation", exact: true })).toBeVisible();
  const composer = page.getByRole("textbox", { name: "Message Harness" });
  await composer.fill("Keep these notes");
  await page.getByRole("button", { name: /^Stash prompt/ }).click();
  await expect(composer).toHaveValue("");
  await expect(page.getByRole("button", { name: "Prompt Stash: 1 stashed prompt" })).toBeVisible();
  expect(warnings).toEqual([]);
});
