import { mkdirSync } from "node:fs";
import { expect, test } from "./fixtures.ts";

test("scrolling keeps a dragged queue row attached to the stationary pointer", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 460 });
  await page.goto("/tests/composer-queue-scroll.fixture.html");
  const list = page.locator(".pending-queue-list");
  const rows = list.locator(".pending-item");
  await expect(rows).toHaveCount(24);
  const first = await rows.first().boundingBox();
  const destination = await rows.nth(7).boundingBox();
  const grip = await rows.first().locator(".pending-grip").boundingBox();
  await page.mouse.move(grip!.x + grip!.width / 2, grip!.y + grip!.height / 2);
  await page.mouse.down();
  await list.evaluate((element, distance) => { element.scrollTop = distance; }, destination!.y - first!.y + 1);
  const evidence = process.env.COMPOSER_QUEUE_EVIDENCE;
  if (evidence) {
    mkdirSync(evidence, { recursive: true });
    await page.screenshot({ path: `${evidence}/queue-scroll-pointer.png` });
  }
  await expect.poll(async () => (await rows.first().boundingBox())!.y).toBeCloseTo(first!.y, 0);
  await page.mouse.up();
  const order = await page.evaluate(async () => (await import("/tests/composer-queue-scroll.fixture.ts")).queueOrder());
  expect(order.indexOf("queue-1")).toBe(7);
});

test("cancelling a queue drag removes its scroll interaction", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 460 });
  await page.goto("/tests/composer-queue-scroll.fixture.html");
  const list = page.locator(".pending-queue-list");
  const rows = list.locator(".pending-item");
  await expect(rows).toHaveCount(24);
  const grip = await rows.first().locator(".pending-grip").boundingBox();
  await page.mouse.move(grip!.x + grip!.width / 2, grip!.y + grip!.height / 2);
  await page.mouse.down();
  await page.keyboard.press("Escape");
  await list.evaluate(element => { element.scrollTop = 180; });
  await page.mouse.up();
  await expect(list).not.toHaveClass(/is-dragging/);
  const order = await page.evaluate(async () => (await import("/tests/composer-queue-scroll.fixture.ts")).queueOrder());
  expect(order[0]).toBe("queue-1");
});

test("scrolling during a queue drag drops beside the row under the pointer", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 460 });
  await page.goto("/tests/composer-queue-scroll.fixture.html");
  const list = page.locator(".pending-queue-list");
  const rows = list.locator(".pending-item");
  await expect(rows).toHaveCount(24);
  const firstGrip = rows.first().locator(".pending-grip");
  const grip = await firstGrip.boundingBox();
  await page.mouse.move(grip!.x + grip!.width / 2, grip!.y + grip!.height / 2);
  await page.mouse.down();
  await list.evaluate(element => { element.scrollTop = 180; });
  const target = rows.nth(10);
  const bounds = await target.boundingBox();
  await page.mouse.move(bounds!.x + 5, bounds!.y + bounds!.height - 2);
  await page.mouse.up();
  const evidence = process.env.COMPOSER_QUEUE_EVIDENCE;
  if (evidence) {
    mkdirSync(evidence, { recursive: true });
    await page.screenshot({ path: `${evidence}/queue-scroll-drop.png` });
  }
  const order = await page.evaluate(async () => (await import("/tests/composer-queue-scroll.fixture.ts")).queueOrder());
  expect(order.indexOf("queue-1")).toBe(10);
  expect(order.slice(9, 12)).toEqual(["queue-11", "queue-1", "queue-12"]);
});
