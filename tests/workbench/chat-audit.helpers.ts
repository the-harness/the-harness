import type { Page } from "./component-fixtures.ts";

export async function mount(page: Page, text: string, images = false) {
  await page.goto("/tests/empty.html");
  return page.evaluate(async ({text,images}) => (await import("/tests/chat-audit.fixture.ts")).mountChatAudit(text, images),{text,images});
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
