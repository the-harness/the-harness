import { test, expect, evidence, mount, standalone } from "./auth-connection-audit-support.ts";

for (const mode of ["standalone", "embedded"] as const) {
  test(`${mode} network sign-in failure restores keyboard focus`, async ({ page, preview }) => {
    await page.route("**/api/auth/status", (route) => route.fulfill({ json: { authRequired: true } }));
    await page.route("**/api/auth/login", (route) => route.abort());
    if (mode === "standalone") await standalone(page, preview); else await mount(page, preview, "auth");
    const password = page.getByLabel("Password", { exact: true });
    await password.fill("fixture-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("Network error");
    await evidence(page, `login-network-focus-${mode}`);
    await expect(password).toBeFocused();
  });
}

test("retrying authentication preserves keyboard focus after another failure", async ({ page, preview }) => {
  await page.route("**/api/auth/status", (route) => route.fulfill({ status: 503 }));
  await mount(page, preview, "auth");
  const retry = page.getByRole("button", { name: "Retry authentication check", exact: true });
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toContainText("Unable to check authentication");
  await evidence(page, "auth-retry-focus");
  await expect(page.getByLabel("Password", { exact: true })).toBeFocused();
});
