import { expect, test, open, capture } from "./integrations-next.fixture.ts";

test("ACP clearing the last advanced field keeps its disclosure open", async ({ page }) => {
  await open(page, "acp");
  const environment = page.getByRole("textbox", { name: "Environment variables", exact: false });
  await environment.fill("");
  await capture(page, "acp-clear-advanced");
  await expect(environment).toBeVisible();
  await expect(environment).toBeFocused();
  await environment.fill("TOKEN=replacement");
  await expect(environment).toHaveValue("TOKEN=replacement");
});
