import { expect, type Page } from "./component-fixtures.ts";

const fixture = "/tests/integrations-next.fixture.ts";
export async function open(page: Page, view: string) {
  await page.goto(`/tests/integrations-next.fixture.html?view=${view}`);
  await expect(page.locator("#app[data-v-app] main")).toBeVisible();
}
export async function call(page: Page, name: string, ...args: unknown[]) {
  return page.evaluate(async ({ fixture, name, args }) => (await import(fixture))[name](...args), { fixture, name, args });
}

export { expect, test } from "./component-fixtures.ts";
