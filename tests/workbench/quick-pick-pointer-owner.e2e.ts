import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "./fixtures.ts";
import type { UiQuickInputService } from "../../packages/ui-quick-input/src/index.ts";

const moduleUrl = (path: string) =>
  `/@fs${fileURLToPath(new URL(`../../packages/${path}`, import.meta.url))}`;

function pickController(page: Page, multiple: boolean) {
  return page.evaluateHandle(
    async ({ quickInput, multiple }) => {
      const [{ appScope }, { UiQuickInputService }] = await Promise.all([
        import("/tests/app-scope.ts"),
        import(quickInput),
      ]);
      const service = appScope().get(UiQuickInputService) as UiQuickInputService;
      return (title: "Old" | "New") => {
        const options = { title: `${title} request` };
        const item = { label: `${title} choice`, picked: title === "New" };
        const result = multiple
          ? service
              .showQuickPickMany(
                [{ label: `${title} other`, picked: title === "Old" }, item],
                options,
              )
              .then((items) => items?.map(({ label }) => label))
          : service.showQuickPick([item], options).then((item) => item?.label);
        return { result };
      };
    },
    {
      quickInput: moduleUrl("ui-quick-input/src/index.ts"),
      multiple,
    },
  );
}

for (const multiple of [false, true]) {
  const control = multiple ? "OK" : "row";
  for (const interaction of ["pointer release", "same-event dispatch"] as const) {
    test(`a prior Quick Pick ${control} cannot select the replacement through ${interaction}`, async ({
      page,
    }) => {
      await page.goto("/");
      await expect(page.getByRole("region", { name: "Files", exact: true })).toBeVisible();
      const openPick = await pickController(page, multiple);

      const previous = await openPick.evaluateHandle((open) => open("Old"));
      const dialog = page.getByRole("dialog");
      const oldItem = dialog.getByText("Old choice", { exact: true });
      const newItem = dialog.getByText("New choice", { exact: true });
      const ok = dialog.getByRole("button", { name: "OK", exact: true });
      const oldControl = multiple ? ok : oldItem;
      const newControl = multiple ? ok : newItem;
      await expect(oldItem).toBeVisible();

      let replacement;
      if (interaction === "pointer release") {
        const position = (await oldControl.boundingBox())!;
        await page.mouse.move(position.x + position.width / 2, position.y + position.height / 2);
        await page.mouse.down();
        replacement = await openPick.evaluateHandle((open) => open("New"));
        await expect(newItem).toBeVisible();
        await page.mouse.up();
      } else {
        replacement = await oldControl.evaluateHandle((element, open) => {
          const next = open("New");
          element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
          return next;
        }, openPick);
      }

      expect(await previous.evaluate(({ result }) => result)).toBeUndefined();
      await expect(newItem).toBeVisible();
      await newControl.click();
      expect(await replacement.evaluate(({ result }) => result)).toEqual(
        multiple ? ["New choice"] : "New choice",
      );
      await expect(dialog).toHaveCount(0);
    });
  }
}

test("replacing focused Quick Pick controls moves focus directly to the current filter", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("region", { name: "Files", exact: true })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+,");
  const settingsSearch = page.getByRole("searchbox", { name: "Search settings", exact: true });
  await expect(settingsSearch).toBeFocused();
  const openPick = await pickController(page, true);

  for (const control of ["checkbox", "button"] as const) {
    await openPick.evaluateHandle((open) => open("Old"));
    const prior = page.getByRole("dialog", { name: "Old request", exact: true });
    await prior.getByRole("combobox").fill("choice");
    const oldControl = prior.getByRole(control, {
      name: control === "checkbox" ? "Old choice" : "OK",
      exact: true,
    });
    await oldControl.focus();
    await expect(oldControl).toBeFocused();

    const recording = await page.evaluateHandle(() => {
      const targets: Array<{ role: string | null; label: string | null; value: string | null }> = [];
      const record = ({ target }: FocusEvent) => {
        if (target instanceof HTMLElement) {
          targets.push({
            role: target.getAttribute("role"),
            label: target.getAttribute("aria-label"),
            value: target instanceof HTMLInputElement ? target.value : null,
          });
        }
      };
      document.addEventListener("focusin", record);
      return { targets, stop: () => document.removeEventListener("focusin", record) };
    });
    const current = page.getByRole("dialog", { name: "New request", exact: true });
    const filter = current.getByRole("combobox", { name: "New request", exact: true });
    try {
      await openPick.evaluateHandle((open) => open("New"));
      await expect(filter).toBeFocused();
      expect(await recording.evaluate(({ targets }) => targets)).toEqual([
        { role: "combobox", label: "New request", value: "" },
      ]);
    } finally {
      await recording.evaluate(({ stop }) => stop());
    }

    await filter.dispatchEvent("keydown", { key: "Escape", isComposing: true, cancelable: true });
    await expect(filter).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(current).toHaveCount(0);
    await expect(settingsSearch).toBeFocused();
  }
});
