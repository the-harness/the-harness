import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";
const builtins = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ?? "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";
test("official Markdown pickers insert native snippets with placeholders, undo and cancel", async ({page}) => {
  test.skip(!existsSync(join(builtins,"markdown-language-features/package.json")), "Requires official Markdown extension");
  test.setTimeout(90_000);page.setDefaultTimeout(8000);
  const artifacts = join(import.meta.dirname,"../../temp/artifacts");mkdirSync(artifacts,{recursive:true});
  const root=mkdtempSync(join(artifacts,"markdown-snippet-"));
  try {
    writeFileSync(join(root,"source.md"),"# Selected\n");
    writeFileSync(join(root,"target-one.md"),"# One\n");writeFileSync(join(root,"target-two.md"),"# Two\n");
    writeFileSync(join(root,"pixel-two.svg"),'<svg xmlns="http://www.w3.org/2000/svg"/>');
    writeFileSync(join(root,"pixel.svg"),'<svg xmlns="http://www.w3.org/2000/svg"/>');
    await page.goto("/");await expect(page.getByRole("button",{name:"Open command palette"})).toBeVisible();
    await page.evaluate(async root => (await import("/tests/vscode-builtin-languages.fixture.ts")).openWorkspace(root),root);
    await page.evaluate(async path => (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(path),join(root,"source.md"));
    const state=()=>page.evaluate(async()=>(await import("/tests/markdown-snippet-edits.fixture.ts")).state());
    await expect.poll(async()=>(await state()).ready,{timeout:30000}).toBe(true);
    const run=async(command:string,files:string[]|undefined)=>{console.log("picker",command,files);
      await page.evaluate(async()=>(await import("/tests/markdown-snippet-edits.fixture.ts")).select());
      const pending=page.evaluate(async command=>(await import("/tests/markdown-snippet-edits.fixture.ts")).command(command),command);
      const dialog=page.getByRole("dialog").last();await expect(dialog).toBeVisible();
      if(!files) await expect(async()=>{if(await dialog.isVisible())await dialog.getByRole("button",{name:"Cancel",exact:true}).click();await expect(dialog).not.toBeVisible({timeout:500});}).toPass({timeout:8000});
      else {for(const file of files){const option=dialog.getByRole("option",{name:file,exact:true});await expect(async()=>{await option.click();await expect(option).toHaveAttribute("aria-selected","true",{timeout:500});}).toPass({timeout:8000});}await dialog.locator("footer button").last().click();}
      console.log("accepted");await pending;console.log("resolved",await state());await expect(dialog).not.toBeVisible();
    };
    await run("markdown.editor.insertLinkFromWorkspace",["target-one.md"]);
    await expect.poll(state).toMatchObject({text:"# [Selected](target-one.md)\n",selection:"Selected",focused:true});
    await page.keyboard.type("Named");await expect.poll(async()=>(await state()).text).toBe("# [Named](target-one.md)\n");
    await page.keyboard.press("Escape");await page.keyboard.press("ControlOrMeta+z");await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(async()=>(await state()).text).toBe("# Selected\n");
    await page.keyboard.press("ControlOrMeta+Shift+z");await expect.poll(async()=>(await state()).text).toBe("# [Selected](target-one.md)\n");
    await page.keyboard.press("ControlOrMeta+z");
    await run("markdown.editor.insertLinkFromWorkspace",["target-one.md","target-two.md"]);
    await expect.poll(async()=>(await state()).text).toBe("# [Selected](target-one.md) [Selected](target-two.md)\n");
    await page.keyboard.press("Escape");await page.keyboard.press("ControlOrMeta+z");await expect.poll(async()=>(await state()).text).toBe("# Selected\n");
    await run("markdown.editor.insertImageFromWorkspace",["pixel.svg"]);
    await expect.poll(state).toMatchObject({text:"# ![Selected](pixel.svg)\n",selection:"Selected",focused:true});
    await page.keyboard.press("Escape");await page.keyboard.press("ControlOrMeta+z");await expect.poll(async()=>(await state()).text).toBe("# Selected\n");
    await run("markdown.editor.insertImageFromWorkspace",["pixel.svg","pixel-two.svg"]);
    await expect.poll(async()=>(await state()).text).toBe("# ![Selected](pixel.svg)\n![Selected](pixel-two.svg)\n");
    await page.keyboard.press("Escape");await page.keyboard.press("ControlOrMeta+z");await expect.poll(async()=>(await state()).text).toBe("# Selected\n");
    await run("markdown.editor.insertImageFromWorkspace",undefined);await expect.poll(async()=>(await state()).text).toBe("# Selected\n");
    await run("markdown.editor.insertLinkFromWorkspace",undefined);await expect.poll(async()=>(await state()).text).toBe("# Selected\n");
    await page.screenshot({path:join(root,"result.png")});console.info(`Markdown snippet evidence: ${root}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("snippet workspace batches reject unsupported edits before changing the visible document", async ({page}) => {
  test.setTimeout(90_000);
  const artifacts=join(import.meta.dirname,"../../temp/artifacts");mkdirSync(artifacts,{recursive:true});
  const root=mkdtempSync(join(artifacts,"snippet-batches-"));
  try {const extension=join(root,"extensions","snippet-probe");mkdirSync(extension,{recursive:true});
    writeFileSync(join(root,"source.md"),"# Selected\n");writeFileSync(join(root,"other.md"),"other\n");
    writeFileSync(join(extension,"package.json"),JSON.stringify({publisher:"fixture",name:"snippet-probe",version:"1.0.0",main:"./index.cjs",activationEvents:["onCommand:fixture.snippetBatch"]}));
    writeFileSync(join(extension,"index.cjs"),String.raw`
  const v=require('vscode');exports.activate=({subscriptions})=>subscriptions.push(v.commands.registerCommand('fixture.snippetBatch',async(mode)=>{
   const editor=v.window.activeTextEditor;const uri=editor.document.uri;const edit=new v.WorkspaceEdit();
   const snippet=(line,col,text)=>v.SnippetTextEdit.insert(new v.Position(line,col),new v.SnippetString(text));
   const first=snippet(0,0,'\${1:Left} ');
   if(mode==='mixed'){edit.set(uri,[first,v.TextEdit.insert(new v.Position(0,2),'text')]);}
   else if(mode==='resources'){edit.set(uri,[first]);edit.set(v.Uri.joinPath(v.workspace.workspaceFolders[0].uri,'other.md'),[snippet(0,0,'other')]);}
   else if(mode==='invalid'){edit.set(uri,[first,snippet(99,0,'invalid')]);}
   else if(mode==='overlap'){edit.set(uri,[first,snippet(0,0,'overlap')]);}
   else if(mode==='whitespace'){first.keepWhitespace=true;edit.set(uri,[first]);}
   else edit.set(uri,[first,snippet(0,2,'\${2:Right} ')]);
   return v.workspace.applyEdit(edit);
  }));
  `);
    await page.goto("/");await expect(page.getByRole("button",{name:"Open command palette"})).toBeVisible();
    await page.evaluate(async({extensions,root})=>(await import("/tests/vscode-builtin-languages.fixture.ts")).prepareContributions(extensions,root),{extensions:join(root,"extensions"),root});
    await page.evaluate(async path=>(await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(path),join(root,"source.md"));
    const state=()=>page.evaluate(async()=>(await import("/tests/markdown-snippet-edits.fixture.ts")).state());
    await expect.poll(async()=>(await state()).ready,{timeout:30000}).toBe(true);
    const command=(mode:string)=>page.evaluate(async mode=>(await import("/tests/markdown-snippet-edits.fixture.ts")).command("fixture.snippetBatch",mode),mode);
    for(const mode of ["mixed","resources","invalid","overlap","whitespace"]){expect(await command(mode),mode).toBe(false);expect((await state()).text).toBe("# Selected\n");}
    await page.evaluate(async()=>(await import("/tests/markdown-snippet-edits.fixture.ts")).readonly(true));
    expect(await command("valid")).toBe(false);expect((await state()).text).toBe("# Selected\n");
    await page.evaluate(async()=>(await import("/tests/markdown-snippet-edits.fixture.ts")).readonly(false));
    expect(await command("valid")).toBe(true);
    await expect.poll(state).toMatchObject({text:"Left # Right Selected\n",selection:"Left",focused:true});
    await page.keyboard.press("Tab");await expect.poll(async()=>(await state()).selection).toBe("Right");
    await page.keyboard.press("Escape");await page.keyboard.press("ControlOrMeta+z");await expect.poll(async()=>(await state()).text).toBe("# Selected\n");
    await page.keyboard.press("ControlOrMeta+Shift+z");await expect.poll(async()=>(await state()).text).toBe("Left # Right Selected\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
