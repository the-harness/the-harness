import { expect, test, waitForWorkbench } from "./fixtures.ts";
import { mkdirSync } from "node:fs";
const out = new URL("../../temp/artifacts/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const stage = process.env.SHELL_STAGE ?? "after";
test("mobile sidebar keyboard reveal keeps focus in visible content", async ({page}) => {
 await page.setViewportSize({width:375,height:700});
 await page.goto("/"); await waitForWorkbench(page);
 await page.evaluate(async()=> (await import("/tests/shell-round3.fixture.ts")).openTabs());
 await page.getByRole("textbox",{name:"Available input",exact:true}).focus();
 await page.keyboard.press("ControlOrMeta+b");
 await expect(page.getByRole("region", {name:"Conversations",exact:true})).toBeVisible();
 await page.screenshot({path:out+`mobile-focus-${stage}.png`});
 expect(await page.evaluate(()=>!!document.activeElement?.closest('[data-workbench-part="left"]'))).toBe(true);
});
test("closing a tab restores focus past disabled inputs", async ({page}) => {
 await page.goto("/"); await waitForWorkbench(page);
 await page.evaluate(async()=> (await import("/tests/shell-round3.fixture.ts")).openTabs());
 const close=page.getByRole("button",{name:/^Close A very long/});
 await close.focus(); await page.keyboard.press("Enter");
 await page.screenshot({path:out+`close-focus-${stage}.png`});
 await expect(page.getByRole("textbox",{name:"Available input",exact:true})).toBeFocused();
});
test("long editor titles keep the tab bounded", async ({page}) => {
 await page.setViewportSize({width:800,height:700});
 await page.goto("/"); await waitForWorkbench(page);
 await page.evaluate(async()=> (await import("/tests/shell-round3.fixture.ts")).openTabs());
 const tab=page.locator(".workbench-tab").filter({hasText:"A very long"});
 await tab.scrollIntoViewIfNeeded();
 await page.screenshot({path:out+`long-tab-${stage}.png`});
 expect((await tab.boundingBox())!.width).toBeLessThan(400);
 await expect(tab.getByRole("button", {name:/^Close A very long/})).toBeInViewport({ratio:1});
});
test("horizontal activity navigation wraps at both ends", async ({page}) => {
 await page.goto("/"); await waitForWorkbench(page);
 await page.evaluate(async()=> (await import("/tests/shell-round3.fixture.ts")).setLocation("top"));
 const nav=page.getByRole("navigation",{name:"Workbench views",exact:true}).filter({has:page.getByRole("button",{name:"Conversations",exact:true})});
 const first=nav.getByRole("button").first(); const last=nav.getByRole("button").last();
 await last.focus(); await page.keyboard.press("ArrowRight");
 await page.screenshot({path:out+`activity-wrap-${stage}.png`});
 await expect(first).toBeFocused();
 await page.keyboard.press("ArrowLeft"); await expect(last).toBeFocused();
});
