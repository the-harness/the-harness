import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("create workspace defaults to home directory instead of .harness when Scratch is active", async ({
  page,
}) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await expect(page.getByText("Loading workspaces…")).toBeHidden({ timeout: 15_000 });

  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Message Harness", exact: true })).toBeVisible({
    timeout: 15_000,
  });

  await page
    .getByRole("toolbar", { name: "Sessions actions" })
    .getByRole("button", { name: "Create workspace", exact: true })
    .click();

  const dialog = page.getByRole("dialog", { name: "Create Workspace", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");

  const pathInput = dialog.getByRole("combobox", { name: "Path", exact: true });
  await expect(pathInput).toHaveValue("~");
});
