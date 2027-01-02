import { expect, test, type Page } from "./fixtures.ts";

test.use({ webServerFromWorkspaceRoot: true });

async function output(page: Page) {
  await page.setViewportSize({ width: 700, height: 420 });
  await page.goto("/tests/mount.html?entry=/tests/output-scroll.fixture.ts");
  await expect(page.getByLabel("Output content")).toContainText("Build line 100");
  await page.evaluate(() => {
    const outside = document.createElement("p");
    outside.id = "outside-output";
    outside.textContent = "Private text outside Output";
    document.querySelector("#app")!.prepend(outside);
    document.querySelector<HTMLElement>("#app > div")!.style.height = "360px";
  });
}

test("Output select-all shortcut selects only the focused output channel", async ({ page }) => {
  await output(page);
  const log = page.getByLabel("Output content");
  await log.focus();
  await log.press("ControlOrMeta+a");
  const selection = await page.evaluate(() => window.getSelection()?.toString());
  expect(selection).toContain("Build line 001");
  expect(selection).not.toContain("Private text outside Output");
});

test("Output Copy does not include a selection extending into another panel", async ({ page }) => {
  await output(page);
  const log = page.getByLabel("Output content");
  await page.evaluate(() => {
    const output = document.querySelector(".output-log")!;
    const outside = document.querySelector("#outside-output")!;
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.setBaseAndExtent(output.firstChild!, 0, outside.firstChild!, outside.textContent!.length);
  });
  await log.dispatchEvent("contextmenu", { clientX: 150, clientY: 100 });
  await expect(page.getByRole("menuitem", { name: "Copy", exact: true })).toHaveAttribute("data-disabled", "");
});

test("Output keeps selected historical text when the channel appends new lines", async ({ page }) => {
  await output(page);
  const log = page.getByLabel("Output content");
  await log.evaluate((element) => {
    element.scrollTop = 0;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let text = walker.nextNode();
    while (text && !text.textContent) text = walker.nextNode();
    if (!text) throw new Error("Output has no text to select");
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 14);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  });
  await page.evaluate(async () => (await import("/tests/output-scroll.fixture.ts")).appendBuild());
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("Build line 001");
});
