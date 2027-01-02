import { expect, test } from "./component-fixtures.ts";
import { chatAuditOptions, copySelection, mount } from "./chat-audit.helpers.ts";

test.setTimeout(120_000);
test.use(chatAuditOptions);

for(const sample of [
  {id:"inline-spaces",text:"Run `a  b` exactly as shown.",expected:"Run a  b exactly as shown."},
  {id:"ordered-list",text:"3. Build the release\n4. Verify the release",expected:"3. Build the release"},
  {id:"task-state",text:"- [x] Build complete\n- [ ] Verification pending",expected:"[x] Build complete"},
  {id:"math",text:"The result is $x^2 + y^2$.",expected:"$x^2 + y^2$"},
]) test(`selected Markdown preserves ${sample.id}`,async({page}) => {
  await mount(page,sample.text);
  if(sample.id==="math") await expect(page.locator(".katex")).toBeVisible();
  const copied=await copySelection(page);
  expect(copied.plain).toContain(sample.expected);
  if(sample.id==="task-state") expect(copied.plain).toContain("[ ] Verification pending");
  if(sample.id==="math") expect(copied.html).toContain(sample.expected);
});
test("rich table copies retain explicit numeric column alignment in another editor",async({page}) => {
  await mount(page,"| Item | Amount |\n| :--- | ---: |\n| Release | 12345 |\n| Check | 8 |");
  const copied=await copySelection(page);
  await page.evaluate(html => {
    const paste=document.createElement("section");paste.id="paste";paste.style.cssText="margin:24px;padding:16px;border:1px solid #555";paste.innerHTML="<p>Pasted into another editor:</p>"+html;document.querySelector("main")!.append(paste);
  },copied.html);
  await expect(page.locator("#paste tbody tr").first().locator("td").last()).toHaveCSS("text-align",/right$/);
});
