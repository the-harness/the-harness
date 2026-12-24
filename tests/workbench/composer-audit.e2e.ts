import { mkdirSync } from "node:fs";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";
test.setTimeout(120000);
const evidence = process.env.COMPOSER_AUDIT_EVIDENCE;
async function capture(page: Page, name: string) {
  if (!evidence) return;
  mkdirSync(evidence, {recursive:true});
  await page.screenshot({path:`${evidence}/${name}.png`});
}
async function fixture(page: Page, method: keyof typeof import("../../apps/web/tests/composer-audit.fixture.ts")) {
  return page.evaluate(async method => (await import("/tests/composer-audit.fixture.ts"))[method](), method);
}
async function openChat(page: Page) {
  await page.goto("/",{waitUntil:"domcontentloaded"});
  await waitForWorkbench(page);
  await expect.poll(() => page.evaluate(async () => (await import("/tests/composer-audit.fixture.ts")).ready()), {timeout:90000}).toBe(true);
  await page.getByRole("button", {name:"Open command palette",exact:true}).press("ControlOrMeta+n");
  const input = page.getByRole("textbox", {name:"Message Harness",exact:true});
  await expect(input).toBeVisible();
  await fixture(page, "resetComposer");
  await fixture(page, "installCommands");
  return input;
}

test("executing a focused slash suggestion restores message entry focus", async ({page}) => {
  const input = await openChat(page);
  await input.fill("/instant-fixture");
  const option=page.getByRole("option", {name:/^\/instant-fixture\b/});
  await option.focus(); await option.press("Enter");
  await expect(input).toHaveValue("");
  await capture(page,"slash-focus");
  await expect(input).toBeFocused();
});

test("slash suggestions close when focus leaves a keyboard focused option", async ({page}) => {
  const input=await openChat(page); await input.fill("/instant-fixture");
  await page.getByRole("option",{name:/^\/instant-fixture\b/}).focus();
  await page.getByRole("button",{name:"Attach images",exact:true}).focus();
  await capture(page,"slash-blur");
  await expect(page.getByRole("listbox",{name:"Slash commands"})).toHaveCount(0);
});

test("finishing an earlier slash command preserves attachments in the new draft",async({page})=>{
  const input=await openChat(page); await input.fill("/delayed-fixture"); await input.press("Enter");
  await expect.poll(()=>fixture(page,"executionCount")).toBe(1);
  await input.fill("Keep my new draft");
  await page.locator('.composer input[type="file"]').setInputFiles({name:"retry.png",mimeType:"image/png",buffer:Buffer.alloc(0)});
  await expect(page.getByText("Retry or remove failed images.",{exact:true})).toBeVisible();
  await fixture(page,"finishCommand");
  await capture(page,"slash-new-attachment");
  await expect(page.getByRole("button",{name:"Remove retry.png",exact:true})).toBeAttached();
  await expect(input).toHaveValue("Keep my new draft");
});

test("editing draft text preserves the focused saved attachment control",async({page})=>{
  await openChat(page); await fixture(page,"addDraftImage");
  const remove=page.getByRole("button",{name:"Remove saved.png",exact:true}); await remove.focus();
  await fixture(page,"updateDraftText"); await capture(page,"attachment-identity");
  await expect(remove).toBeFocused();
});

test("editing a queued missing image reports unavailable attachment",async({page})=>{
  await openChat(page); await fixture(page,"addMissingQueueImage");
  await page.getByRole("button",{name:"Edit queued message 1: Queued image review",exact:true}).click();
  await expect(page.getByRole("img",{name:"lost.png",exact:true}).last()).toBeAttached();
  try {
    await expect(page.getByRole("status").filter({hasText:"A saved image is unavailable"})).toBeVisible();
  } finally {
    await capture(page,"queue-missing-image");
  }
  await expect(page.getByRole("button",{name:"Finish editing",exact:true})).toBeDisabled();
});


test("late slash failure does not resurrect text after a newer draft was cleared",async({page})=>{
  const input=await openChat(page); await input.fill("/reject-fixture"); await input.press("Enter");
  await expect.poll(()=>fixture(page,"executionCount")).toBe(1);
  await input.fill("A newer draft that I decided to discard"); await input.clear();
  await fixture(page,"failCommand");
  await expect(page.getByText("Delayed fixture failed",{exact:true}).first()).toBeVisible();
  await capture(page,"slash-late-failure");
  await expect(input).toHaveValue("");
});

test("modified arrow keys do not open the model picker",async({page})=>{
  await openChat(page);
  const trigger=page.getByRole("button",{name:"Select model",exact:true});
  await trigger.focus(); await trigger.press("Shift+ArrowDown");
  await capture(page,"model-modifier");
  await expect(page.getByRole("searchbox",{name:"Search models",exact:true})).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.press("ArrowDown");
  const search=page.getByRole("searchbox",{name:"Search models",exact:true});
  await expect(search).toBeFocused();
  await search.press("Shift+Enter");
  await expect(search).toBeVisible();
  await search.press("Enter");
  await expect(search).toHaveCount(0);
});
