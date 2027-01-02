import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "./fixtures.ts";

test("extension closeActiveEditor preserves a cancelled draft and closes a saved editor", async ({ page }) => {
  const root = mkdtempSync(join(resolve("temp/artifacts"), "close-active-editor-"));
  try {
    const extensions = join(root, "extensions");
    const probe = join(extensions,"probe");
    mkdirSync(probe,{recursive:true});
    writeFileSync(join(root,"draft.txt"),"Saved text");
    writeFileSync(join(probe,"package.json"),JSON.stringify({publisher:"audit",name:"close-editor",version:"1.0.0",main:"extension.cjs",activationEvents:["onCommand:audit.closeEditor"]}));
    writeFileSync(join(probe,"extension.cjs"),`
      const v=require("vscode");
      exports.activate=context=>context.subscriptions.push(v.commands.registerCommand("audit.closeEditor",()=>v.commands.executeCommand("workbench.action.closeActiveEditor")));
    `);
    const errors: string[]=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.goto("/");
    await expect(page.getByRole("button",{name:"Open command palette",exact:true})).toBeVisible();
    await page.evaluate(async({root,extensions})=>(await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(root,extensions,true),{root,extensions});
    const host=()=>page.evaluate(async()=>(await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost());
    await expect.poll(host).toBeTruthy();
    const id=await host();
    const close=()=>page.evaluate(async(id)=>(await import("/tests/vscode-virtual-workbench.fixture.ts")).execute(id,"audit.closeEditor",[]),id!);
    const open=()=>page.evaluate(async(path)=>(await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(path),join(root,"draft.txt"));
    await open();
    const lines=page.locator(".file-editor-monaco .view-lines").first();
    await expect(lines).toContainText("Saved text");
    await lines.click();await page.keyboard.press("ControlOrMeta+a");await page.keyboard.insertText("Unsaved local draft");
    await expect(page.getByText("Unsaved changes",{exact:true})).toBeVisible();
    const confirmation=page.waitForEvent("dialog");
    page.once("dialog",dialog=>dialog.dismiss());
    expect(await close()).toBe(false);
    expect((await confirmation).message()).toContain("Discard unsaved changes in draft.txt?");
    await expect(lines).toContainText("Unsaved local draft");
    await expect(page.getByRole("tab",{name:/draft\.txt$/})).toBeVisible();
    expect(readFileSync(join(root,"draft.txt"),"utf8")).toBe("Saved text");
    await lines.click();await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(()=>readFileSync(join(root,"draft.txt"),"utf8")).toBe("Unsaved local draft");
    expect(await close()).toBe(true);
    await expect(page.getByRole("tab",{name:"draft.txt",exact:true})).toHaveCount(0);
    await open();await expect(lines).toContainText("Unsaved local draft");
    expect(errors).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
