import { mkdirSync } from "node:fs";
import { expect, type Page } from "./fixtures.ts";

const evidence = process.env.COMPOSER_NEXT_EVIDENCE;
export async function capture(page: Page, name: string) {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/${name}.png` });
}
export async function fixture(page: Page, method: keyof typeof import("../../apps/web/tests/composer-ux100.fixture.ts")) {
  return page.evaluate(async method => (await import("/tests/composer-ux100.fixture.ts"))[method](), method);
}
export async function open(page: Page, mode = "composer") {
  await page.goto(`/tests/composer-ux100.fixture.html?mode=${mode}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#app[data-v-app]")).toBeVisible();
  return page.getByRole("textbox", { name: "Message Harness", exact: true });
}
export const image = (name: string) => ({
  name,
  mimeType: "image/png",
  buffer: Buffer.from(name === "first.png"
    ? "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAQklEQVR4nO3OQQ0AIAwAsYlDEMrRgAuOR5MK6Jy9vjL5QEhISKgeCAkJCdUDISEhoXogJCQkVA+EhISE6oGQkNBjF3qrstMAadhCAAAAAElFTkSuQmCC"
    : "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAQklEQVR4nO3OQQ0AIAwAsblDFIpxgQuOR5MK6Kx9vjL5QEhISKgeCAkJCdUDISEhoXogJCQkVA+EhISE6oGQkNBjFyaJA+K5MuNNAAAAAElFTkSuQmCC", "base64"),
});
