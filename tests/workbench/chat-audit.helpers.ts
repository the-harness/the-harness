import type { Page } from "./fixtures.ts";

export async function mount(page: Page, text: string, images = false) {
  await page.goto("/tests/chat-audit.fixture.html");
  return page.evaluate(async ({text,images}) => (await import("/tests/chat-audit.fixture.ts")).mountChatAudit(text, images),{text,images});
}
export async function evidence(page: Page, id: string, value?: string) {
  if(value !== undefined) await page.evaluate(value => {
    const result=document.createElement("pre"); result.textContent=`Copied text: ${JSON.stringify(value)}`; result.style.cssText="white-space:pre-wrap;margin:24px;padding:16px;border:1px solid #555";document.querySelector("main")!.append(result);
  },value);
  await page.screenshot({animations:"disabled",path:`temp/artifacts/chat-audit/${id}-${process.env.UX_PHASE ?? (process.env.UX_NARROW === "1" ? "narrow" : "after")}.png`});
}
export async function copySelection(page: Page) {
  return page.locator(".markdown").evaluate(el => {
    const range=document.createRange();range.selectNodeContents(el);
    const selection=window.getSelection()!; selection.removeAllRanges();selection.addRange(range);
    const data=new DataTransfer();el.dispatchEvent(new ClipboardEvent("copy",{bubbles:true,cancelable:true,clipboardData:data}));selection.removeAllRanges();
    return {plain:data.getData("text/plain"),html:data.getData("text/html")};
  });
}
export const chatAuditOptions = {
  permissions:["clipboard-read","clipboard-write"],
  ...(process.env.UX_NARROW === "1" ? {viewport:{width:390,height:844}} : {}),
};
