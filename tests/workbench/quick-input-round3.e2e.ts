import { expect, test, type Page } from "./component-fixtures.ts";
async function mount(page: Page, pending = false) {
  await page.goto("/tests/empty.html");
  await page.evaluate(async pending => (await import("/tests/quick-input-round3.fixture.ts")).mount(pending), pending);
}
test("programmatic quick pick activity is scrolled into view", async ({ page }) => {
  await mount(page);
  await page.evaluate(async () => (await import("/tests/quick-input-round3.fixture.ts")).activateLast());
  await expect(page.getByRole("option", { name: "Candidate 40", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("option", { name: "Candidate 40", exact: true })).toBeInViewport();
});
test("a pending grouped pick starts on a selectable option", async ({ page }) => {
  await mount(page, true);
  await expect(page.getByRole("option", { name: "Candidate 01", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("combobox").press("Enter");
  await expect.poll(() => page.evaluate(async () => (await import("/tests/quick-input-round3.fixture.ts")).selectionResult())).toEqual({ label: "Candidate 01" });
});
test("quick pick separators do not announce selection state", async ({ page }) => {
  await mount(page);
  await expect(page.getByRole("separator")).not.toHaveAttribute("aria-selected");
});
test("PageDown and PageUp navigate quick pick options", async ({ page }) => {
  await mount(page);
  const input = page.getByRole("combobox");
  await input.press("PageDown");
  await expect(page.getByRole("option", { name: "Candidate 09", exact: true })).toHaveAttribute("aria-selected", "true");
  await input.press("PageUp");
  await expect(page.getByRole("option", { name: "Candidate 01", exact: true })).toHaveAttribute("aria-selected", "true");
});

test("hovering a cropped quick pick row does not scroll the list", async ({ page }) => {
  await mount(page);
  const list = page.getByRole("listbox");
  await list.evaluate(element => { element.style.maxHeight = "131px"; });
  const cropped = await list.evaluate(element => {
    const viewport = element.getBoundingClientRect();
    const row = [...element.querySelectorAll<HTMLElement>('[role="option"]')].find(row => {
      const bounds = row.getBoundingClientRect();
      return bounds.top < viewport.bottom && bounds.bottom > viewport.bottom;
    })!;
    const bounds = row.getBoundingClientRect();
    return { label: row.textContent!.trim(), x: bounds.left + 20, y: viewport.bottom - 2, scrollTop: element.scrollTop };
  });
  await page.mouse.move(cropped.x, cropped.y);
  await expect(page.getByRole("option", { name: cropped.label, exact: true })).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => list.evaluate(element => element.scrollTop)).toBe(cropped.scrollTop);
});
