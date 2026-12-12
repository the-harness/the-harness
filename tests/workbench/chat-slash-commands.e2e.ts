import { expect, test } from "./fixtures.ts";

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
  const firstId = await page.evaluate(async () =>
    (await import("/tests/workbench-workspace.fixture.ts")).persistActiveSession(),
  );
  const currentSessionId = () => page.evaluate(async () =>
    (await import("/tests/composer-draft.fixture.ts")).currentSessionId(),
  );
  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await composer.fill("/");
  const menu = page.getByRole("listbox", { name: "Slash commands", exact: true });
  for (const name of ["/new", "/model", "/title"]) {
    await expect(menu.getByRole("option", { name: new RegExp(`^${name}\\b`) })).toBeVisible();
  }
  await composer.fill("/clear");
  await composer.press("Enter");
  await expect(composer).toHaveValue("");
  await expect(page.getByText(/command.execute is not a function/)).toHaveCount(0);
  await expect.poll(currentSessionId).toBe(firstId);

  await composer.fill("/new");
  await composer.press("Enter");
  await expect.poll(currentSessionId).not.toBe(firstId);
  await expect(page.getByRole("heading", { name: "New conversation", exact: true })).toBeVisible();
  await expect(composer).toHaveValue("");
  expect(errors.filter((text) => text.includes("unknown service"))).toEqual([]);
});

test("slash suggestions ignore secondary clicks and support native keyboard activation", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  await page.getByRole("combobox", { name: "Search commands", exact: true }).fill(">New conversation");
  await page.keyboard.press("Enter");
  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await composer.fill("/ti");
  const option = page.getByRole("option", { name: /^\/title\b/ });
  await expect(option).toBeVisible();
  await option.click({ button: "right" });
  await expect(composer).toHaveValue("/ti");
  await expect(option).toBeVisible();
  await option.focus();
  await option.press("Enter");
  await expect(composer).toHaveValue("/title ");
  await expect(composer).toBeFocused();

  await composer.fill("/ti");
  await option.focus();
  await option.press("Space");
  await expect(composer).toHaveValue("/title ");

  await composer.fill("/ti");
  await option.click();
  await expect(composer).toHaveValue("/title ");
  await expect(composer).toBeFocused();
});
