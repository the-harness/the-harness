import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("the Changes panel releases a provider source with its last contributing scope", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async () => (await import("/tests/scm-provider-scope.fixture.ts")).install());

  const provider = page.locator(".scm-provider").filter({ hasText: "Native source control" });
  await expect(provider).toHaveCount(1);
  await expect(provider.getByRole("treeitem", { name: /scoped-source\.ts/ })).toBeVisible();
  await page.evaluate(async () => {
    const fixture = await import("/tests/scm-provider-scope.fixture.ts");
    fixture.disposeFirst();
    fixture.updateSource();
  });
  const updated = page.locator(".scm-provider").filter({ hasText: "Updated source control" });
  await expect(updated).toHaveCount(1);

  await page.evaluate(async () => (await import("/tests/scm-provider-scope.fixture.ts")).disposeSecond());
  await expect(updated).toHaveCount(0);
  await expect(page.getByRole("treeitem", { name: /scoped-source\.ts/ })).toHaveCount(0);

  await page.evaluate(async () => (await import("/tests/scm-provider-scope.fixture.ts")).registerReplacement());
  await expect(updated).toHaveCount(1);
  expect(await page.evaluate(async () =>
    (await import("/tests/scm-provider-scope.fixture.ts")).providerListIsReadonly(),
  )).toBe(true);
});

test("SCM sources registered without an effect scope retain idempotent manual release", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async () => {
    const fixture = await import("/tests/scm-provider-scope.fixture.ts");
    fixture.install();
    fixture.releaseFirstEarly();
    fixture.disposeFirst();
  });
  await expect(page.getByRole("treeitem", { name: /scoped-source\.ts/ })).toHaveCount(1);
  await page.evaluate(async () => (await import("/tests/scm-provider-scope.fixture.ts")).disposeSecond());
  await expect(page.getByRole("treeitem", { name: /scoped-source\.ts/ })).toHaveCount(0);
  await page.evaluate(async () => {
    const fixture = await import("/tests/scm-provider-scope.fixture.ts");
    const release = fixture.registerManual();
    release();
    release();
    fixture.registerManual();
    release();
  });
  await expect(page.getByRole("treeitem", { name: /scoped-source\.ts/ })).toHaveCount(1);
});
