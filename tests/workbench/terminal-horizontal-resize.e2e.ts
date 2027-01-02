import type { TerminalEvent } from "../../packages/terminal/src/contract.ts";
import { expect, test } from "./component-fixtures.ts";
import { mockTerminalTransport } from "./terminal-transport.ts";

const terminalFixture = {
  id: "resize-terminal-0",
  title: "Shell",
  cwd: "/workspace",
  pid: 101,
  cols: 80,
  rows: 24,
  exited: false,
  exitCode: null,
};

test("horizontal terminal dragging debounces resize storms and fits within padded container", async ({
  page,
}) => {
  const resizes: Array<{ cols: number; rows: number }> = [];
  let emitEvent: ((event: TerminalEvent) => void) | undefined;

  await mockTerminalTransport(page, {
    list: () => [terminalFixture],
    resize: (_id, cols, rows) => {
      resizes.push({ cols, rows });
      // Echo resize back like the real backend TerminalService does.
      emitEvent?.({ type: "resize", cols, rows });
    },
    onEvent: (_id, emit) => {
      emitEvent = emit;
    },
  });

  await page.setViewportSize({ width: 960, height: 600 });
  await page.goto("/tests/mount.html?entry=/tests/ui-terminal-panel.fixture.ts");

  const separator = page.getByRole("separator", { name: "Resize terminal tabs", exact: true });
  await expect(separator).toBeVisible();
  await expect.poll(() => resizes.length).toBeGreaterThanOrEqual(1);

  const initialCols = resizes.at(-1)!.cols;

  // Verify xterm screen fits cleanly inside the padded terminal container without right-edge clipping.
  const bounds = await page.locator(".xterm-screen").first().evaluate((screen) => {
    const surface = screen.closest(".terminal-surface");
    const container = surface?.querySelector(".p-1\\.5") ?? surface?.firstElementChild;
    const screenRect = screen.getBoundingClientRect();
    const containerRect = container?.getBoundingClientRect();
    const style = container ? getComputedStyle(container) : null;
    return {
      hasSurface: Boolean(surface),
      screenRight: screenRect.right,
      screenWidth: screenRect.width,
      containerRight: containerRect?.right ?? null,
      paddingRight: style ? parseFloat(style.paddingRight) : null,
      contentRight: containerRect && style ? containerRect.right - parseFloat(style.paddingRight) : null,
    };
  });
  expect(bounds.hasSurface).toBe(true);
  expect(bounds.screenRight).toBeLessThanOrEqual(bounds.contentRight! + 1);

  const countBeforeDrag = resizes.length;
  const box = (await separator.boundingBox())!;
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  for (let step = 1; step <= 8; step += 1) {
    await page.mouse.move(startX - step * 24, startY);
  }

  // While dragging continuously, horizontal resize should be debounced instead of firing on every step.
  expect(resizes.length - countBeforeDrag).toBe(0);

  await page.mouse.up();

  // Releasing the pointer flushes the final resize once with fewer columns.
  await expect.poll(() => resizes.length - countBeforeDrag).toBe(1);
  expect(resizes.at(-1)!.cols).toBeLessThan(initialCols);
});

test("stale backend resize echo does not revert terminal width during horizontal resize", async ({
  page,
}) => {
  const resizes: Array<{ cols: number; rows: number }> = [];
  let emitEvent: ((event: TerminalEvent) => void) | undefined;

  await mockTerminalTransport(page, {
    list: () => [terminalFixture],
    resize: (_id, cols, rows) => {
      resizes.push({ cols, rows });
    },
    onEvent: (_id, emit) => {
      emitEvent = emit;
    },
  });

  await page.setViewportSize({ width: 960, height: 600 });
  await page.goto("/tests/mount.html?entry=/tests/ui-terminal-panel.fixture.ts");
  await expect.poll(() => resizes.length).toBeGreaterThanOrEqual(1);

  const initialCols = resizes.at(-1)!.cols;
  const xtermScreen = page.locator(".xterm-screen").first();
  const initialWidth = (await xtermScreen.boundingBox())!.width;

  // Narrow the viewport horizontally and wait for the debounced resize to commit.
  await page.setViewportSize({ width: 640, height: 600 });
  await expect.poll(() => resizes.at(-1)!.cols).toBeLessThan(initialCols);
  const narrowedCols = resizes.at(-1)!.cols;
  const narrowedWidth = (await xtermScreen.boundingBox())!.width;
  expect(narrowedWidth).toBeLessThan(initialWidth);

  // A delayed echo of the earlier initialCols resize must be ignored instead of snapping back.
  emitEvent?.({ type: "resize", cols: initialCols, rows: resizes[0]!.rows });
  await page.waitForTimeout(50);
  const widthAfterEcho = (await xtermScreen.boundingBox())!.width;
  expect(Math.abs(widthAfterEcho - narrowedWidth)).toBeLessThan(2);

  // Confirm narrowedCols echo is also harmless and does not trigger extra RPC resizes.
  const countBeforeSecondEcho = resizes.length;
  emitEvent?.({ type: "resize", cols: narrowedCols, rows: resizes.at(-1)!.rows });
  await page.waitForTimeout(50);
  expect(resizes.length).toBe(countBeforeSecondEcho);
});
