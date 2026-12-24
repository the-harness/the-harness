import { expect, test, open, call, capture } from "./integrations-next.fixture.ts";

test("Kimi URL writes lock Save, Reset and input until settled", async ({ page }) => {
  await open(page, "settings");
  const input = page.getByRole("textbox", { name: "Kimi Plugin Marketplace URL" });
  await input.fill("https://replacement.example.test/catalog");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => call(page, "calls")).toHaveLength(1);
  await capture(page, "kimi-url-pending");
  await expect(input).toBeDisabled();
  await expect(page.getByRole("button", { name: "Reset", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: /Sav(e|ing)/ })).toBeDisabled();
  await call(page, "complete", 0, "Catalog setting could not be saved");
  await expect(input).toBeEnabled();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  await expect(input).toHaveValue("https://replacement.example.test/catalog");
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(input).toBeDisabled();
  await expect.poll(() => call(page, "calls")).toHaveLength(2);
  await call(page, "complete", 1);
  await expect(input).toBeEnabled();
});

for (const url of ["not a catalog URL", "ftp://catalog.example.test/plugins"]) {
  test(`Kimi URL rejects an unusable catalog endpoint: ${url}`, async ({ page }) => {
    await open(page, "settings");
    const input = page.getByRole("textbox", { name: "Kimi Plugin Marketplace URL" });
    await input.fill(url);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await capture(page, url.startsWith("ftp:") ? "kimi-url-protocol" : "kimi-url-invalid");
    await expect(page.getByRole("alert")).toContainText("Enter an HTTP or HTTPS marketplace URL.");
    expect(await call(page, "calls")).toHaveLength(0);
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await input.fill("https://valid.example.test/catalog");
    await input.press("Enter");
    await expect.poll(() => call(page, "calls")).toHaveLength(1);
  });
}
