import { expect, test } from "../../../tests/workbench/fixtures.ts";

test.use({ storageState: { cookies: [], origins: [] } });

test("the standalone sign-in page follows the browser's light color scheme", async ({ page }, info) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in to Harness" })).toBeVisible();
  if (process.env.LOGIN_EVIDENCE) await page.screenshot({ path: info.outputPath("light.png") });
  await expect(page.getByRole("main")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(page.getByRole("main")).toHaveCSS("color-scheme", "light");
});

test("clicking Sign in returns focus to the invalid password for correction", async ({ page }, info) => {
  await page.goto("/");
  const password = page.getByLabel("Password", { exact: true });
  await password.fill("incorrect-test-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Invalid password");
  if (process.env.LOGIN_EVIDENCE) await page.screenshot({ path: info.outputPath("invalid.png") });
  await expect(password).toBeFocused();
  await expect(password).toHaveCSS("outline-style", "solid");
  await expect(password).toHaveAttribute("aria-invalid", "true");
  await password.fill("another-test-password");
  await expect(page.getByRole("alert")).not.toBeVisible();
});

test("a pending sign-in keeps the submitted password intact", async ({ page }, info) => {
  const response = Promise.withResolvers<void>();
  await page.route("**/api/auth/login", async (route) => {
    await response.promise;
    await route.fulfill({ status: 401, json: { error: "Invalid password" } });
  });
  try {
    await page.goto("/");
    const password = page.getByLabel("Password", { exact: true });
    await password.fill("fixture-password");
    await password.press("Enter");
    await expect(page.getByRole("button", { name: "Signing in..." })).toBeDisabled();
    await password.press("End");
    await page.keyboard.type("extra");
    if (process.env.LOGIN_EVIDENCE) await page.screenshot({ path: info.outputPath("pending.png") });
    await expect(password).toHaveValue("fixture-password");
    response.resolve();
    await expect(page.getByRole("alert")).toHaveText("Invalid password");
    await expect(password).toBeEditable();
  } finally {
    response.resolve();
  }
});
