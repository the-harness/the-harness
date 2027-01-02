import type { Page } from "./component-fixtures.ts";

export async function mount(page: Page) {
  await page.goto("/tests/empty.html");
  await page.evaluate(() => import("/tests/notification-next.fixture.ts"));
}

