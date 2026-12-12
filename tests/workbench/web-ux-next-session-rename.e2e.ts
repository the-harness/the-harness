import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "./fixtures.ts";

test.setTimeout(90_000);
async function capture(page: Page, name: string) {
  const dir = process.env.WEB_UX_NEXT_SESSION_EVIDENCE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}.png`, animations: "disabled" });
}
const navigation = "/tests/ux100-session-navigation.fixture.html";

test("IME keyCode 229 cannot commit or cancel conversation rename", async ({ page }) => {
  await page.goto(navigation);
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  await tree.focus();
  await tree.press("ArrowDown");
  await tree.press("F2");
  const input = page.getByRole("textbox", { name: "Conversation title", exact: true });
  await input.fill("candidate title");
  await input.dispatchEvent("keydown", { key: "Enter", keyCode: 229 });
  await capture(page, "rename-ime-229");
  await expect(input).toBeFocused({ timeout: 1000 });
  await input.dispatchEvent("keydown", { key: "Escape", keyCode: 229 });
  await expect(input).toBeFocused();
  await input.press("Enter");
  await expect(tree.locator('[data-id="conversation-0"]')).toHaveAccessibleName(/^candidate title/);
});
