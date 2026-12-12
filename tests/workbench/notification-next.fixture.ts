import { mkdir } from "node:fs/promises";
import type { Page } from "./fixtures.ts";

export async function mount(page: Page) {
  await page.route("**/notification-next", route => route.fulfill({
    contentType: "text/html", body: '<!doctype html><div id="app"></div>',
  }));
  await page.goto("/notification-next");
  await page.evaluate(() => import("/tests/notification-next.fixture.ts"));
}

export async function capture(page: Page, name: string) {
  const dir = process.env.NOTIFICATION_NEXT_CAPTURE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}.png`, animations: "disabled" });
}
