import { expect, test } from "./fixtures.ts";
import { chatAuditOptions, evidence, mount } from "./chat-audit.helpers.ts";

test.setTimeout(120_000);
test.use(chatAuditOptions);

for(const sample of [
  {id:"csv-boundary-spaces",text:"| Command |\n| --- |\n| `  a  ` |",expected:"Command\n a "},
  {id:"csv-line-break",text:"| Notes |\n| --- |\n| first<br>second |",expected:'Notes\n"first\nsecond"'},
]) test(`CSV preserves ${sample.id}`,async({page}) => {
  await mount(page,sample.text);
  await page.getByRole("button",{name:"Copy as CSV",exact:true}).click();
  const copied=await page.evaluate(()=>navigator.clipboard.readText());
  await evidence(page,sample.id,copied);
  expect(copied).toBe(sample.expected);
});
