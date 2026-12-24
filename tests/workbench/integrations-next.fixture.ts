import { mkdirSync } from "node:fs";
import { expect, type Page } from "./fixtures.ts";

const fixture = "/tests/integrations-next.fixture.ts";
export async function open(page: Page, view: string) {
  await page.goto(`/tests/integrations-next.fixture.html?view=${view}`);
  await expect(page.locator("#app[data-v-app] main")).toBeVisible();
}
export async function call(page: Page, name: string, ...args: unknown[]) {
  return page.evaluate(async ({ fixture, name, args }) => (await import(fixture))[name](...args), { fixture, name, args });
}
export async function capture(page: Page, name: string) {
  const directory = `temp/artifacts/web-ux-next/integrations/${process.env.UX_BEFORE ? "before" : "after"}`;
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/${name}.png`, animations: "disabled" });
}

export { expect, test } from "./fixtures.ts";
