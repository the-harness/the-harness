import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "./fixtures.ts";

const builtins = process.env.HARNESS_VSCODE_BUILTINS_DIR ?? "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";
let directory: string;
const probe = `
const vscode = require("vscode");
exports.activate = context => {
  const changed = new vscode.EventEmitter();
  context.subscriptions.push(changed, vscode.authentication.registerAuthenticationProvider("github", "Local GitHub fixture", {
    onDidChangeSessions: changed.event,
    getSessions: async () => [{id:"fixture", accessToken:"fixture-only", account:{id:"701",label:"fixture-reader"},scopes:["repo","workflow"]}],
    createSession: async () => { throw Error("Real sign-in prohibited"); },
    removeSession: async () => {}
  }));
  context.subscriptions.push(vscode.commands.registerCommand("audit.github.prepare", async root => {
    await vscode.workspace.getConfiguration("github").update("branchProtection", false, vscode.ConfigurationTarget.Global);
    await vscode.workspace.getConfiguration("github").update("showAvatar", false, vscode.ConfigurationTarget.Global);
    const git = await vscode.extensions.getExtension("vscode.git").activate();
    const repo = await git.getAPI(1).openRepository(vscode.Uri.file(root));
    await repo.status();
    await vscode.extensions.getExtension("vscode.github").activate();
    return {root:repo.rootUri.fsPath, remotes:repo.state.remotes, head:repo.state.HEAD};
  }));
  context.subscriptions.push(vscode.commands.registerCommand("audit.github.selection", () => {
    const editor=vscode.window.activeTextEditor;
    return editor && {uri:editor.document.uri.toString(),selection:editor.selection,text:editor.document.getText(editor.selection)};
  }));
};`;

test.use({
  webServerFromWorkspaceRoot: [async ({}, use) => {
    mkdirSync(resolve("temp/artifacts"), {recursive:true});
    directory = mkdtempSync(join(resolve("temp/artifacts"), "github-share-"));
    const routing = join(directory,"routing.cjs");
    writeFileSync(routing, `
const fs = require("node:fs");
const net = require("node:net");
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const o = Array.isArray(args[0]) ? args[0][0] : args[0];
  const h = typeof o === "object" ? o.host || o.hostname : typeof args[1] === "string" ? args[1] : undefined;
  if (h && !["127.0.0.1","localhost","::1"].includes(h)) throw Error("External network prohibited");
  return connect.apply(this,args);
};
const fetch = globalThis.fetch;
const repo = {full_name:"fixture-reader/local-repo",name:"local-repo",description:"Local API fixture",stargazers_count:7,clone_url:"https://github.com/fixture-reader/local-repo.git",ssh_url:"git@github.com:fixture-reader/local-repo.git",default_branch:"main"};
globalThis.fetch = async (input, options) => {
  const url = new URL(typeof input === "string" ? input : input.url || input);
  if (url.hostname !== "api.github.com") return fetch(input, options);
  const method = options?.method || "GET";
  fs.appendFileSync(${JSON.stringify(join(directory,"requests.ndjson"))}, JSON.stringify({method,path:url.pathname,query:url.search}) + "\\n");
  if (method !== "GET") throw Error("Publishing prohibited");
  const data = url.pathname.endsWith("/pulls") ? [{html_url:"https://github.com/fixture-reader/local-repo/pull/17"}] : url.pathname === "/user" ? {login:"fixture-reader",id:701} : url.pathname === "/user/repos" ? [repo] : url.pathname === "/search/repositories" ? {items:[repo]} : url.pathname === "/repos/fixture-reader/local-repo" ? repo : undefined;
  return new Response(JSON.stringify(data || {message:"Not Found"}), {status:data ? 200 : 404,headers:{"content-type":"application/json"}});
};`);
    const previous = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = `${previous ?? ""} --require=${routing}`;
    try { await use(false); }
    finally {
      if(previous === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS=previous;
      rmSync(directory, { recursive: true, force: true });
    }
  }, {scope:"worker"}],
  launchOptions:{args:["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"]}
});

test("official GitHub share commands run from editor, explorer and tab context menus", async ({page,context,baseURL}) => {
  test.setTimeout(120_000);
  test.skip(!existsSync(join(builtins,"github/dist/extension.js")), "Requires official GitHub extension");
  const workspace=join(directory,"workspace"), extensions=join(directory,"extensions");
  mkdirSync(workspace); mkdirSync(extensions);
  const git=(...args:string[])=>execFileSync("git",args,{cwd:workspace,encoding:"utf8"}).trim();
  git("init","-b","main"); git("config","user.name","Fixture"); git("config","user.email","fixture@example.invalid");
  writeFileSync(join(workspace,"hello.txt"),"first sharing marker\nsecond sharing marker\nthird sharing marker\n"); writeFileSync(join(workspace,"other.txt"),"other sharing marker\n"); git("add","hello.txt","other.txt"); git("commit","-m","fixture");
  git("remote","add","origin","https://github.com/fixture-reader/local-repo.git");
  git("update-ref","refs/remotes/origin/main","HEAD"); git("branch","--set-upstream-to=origin/main","main");
  for (const name of ["git-base","git","github"]) cpSync(join(builtins,name),join(extensions,name),{recursive:true});
  const consumer=join(extensions,"probe"); mkdirSync(consumer);
  writeFileSync(join(consumer,"package.json"),JSON.stringify({name:"github-probe",publisher:"audit",version:"1.0.0",main:"index.cjs",activationEvents:["onCommand:audit.github.prepare"]}));
  writeFileSync(join(consumer,"index.cjs"),probe);
  await context.grantPermissions(["clipboard-read","clipboard-write"],{origin:baseURL});
  await page.goto("/"); await expect(page.getByText("Search commands",{exact:true})).toBeVisible({timeout:40_000});
  await page.evaluate(async ({workspace,extensions})=>(await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(workspace,extensions,true),{workspace,extensions});
  await page.getByRole("treeitem", { name: "New workspace, has actions", exact: true }).last().click();
  const active=()=>page.evaluate(async root=>(await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(root),workspace);
  await expect.poll(active,{timeout:40_000}).toBeTruthy(); const host=(await active())!;
  const execute=(command:string,args:unknown[]=[])=>page.evaluate(async ({host,command,args})=>(await import("/tests/vscode-virtual-workbench.fixture.ts")).execute(host,command,args),{host,command,args});
  const state=await execute("audit.github.prepare",[workspace]);
  writeFileSync(join(directory,"repository.json"),JSON.stringify(state,null,2));
  await expect(async () => page.evaluate(async path => (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(path),join(workspace,"hello.txt"))).toPass({timeout:30_000});
  const line=page.locator(".view-line").filter({hasText:"first sharing marker"}).first();
  await line.click();await page.keyboard.press("Home");await page.keyboard.press("Shift+ArrowDown");
  const selection=await execute("audit.github.selection");
  await line.click({button:"right"});
  const copy=page.getByRole("menuitem",{name:"Copy vscode.dev Link",exact:true});
  await expect(copy).toBeVisible();await copy.hover();await page.waitForTimeout(150);
  await page.screenshot({path:join(directory,"editor-share.png")});
  await copy.click();
  await expect.poll(()=>page.evaluate(()=>navigator.clipboard.readText())).toBe("https://vscode.dev/github/fixture-reader/local-repo/blob/main/hello.txt#L1-L2");
  const editorClipboard=await page.evaluate(()=>navigator.clipboard.readText());
  expect(editorClipboard).toBe("https://vscode.dev/github/fixture-reader/local-repo/blob/main/hello.txt#L1-L2");
  const explorer=page.getByRole("tree",{name:"Explorer",exact:true});
  if(!await explorer.isVisible()) await page.getByRole("button",{name:"Toggle workspace panel",exact:true}).click();
  const workspaceFolder=explorer.getByRole("treeitem").filter({hasText:/^workspace$/});
  if(await workspaceFolder.count() && await workspaceFolder.first().getAttribute("aria-expanded")==="false") await workspaceFolder.first().dblclick();
  const other=explorer.getByRole("treeitem",{name:"other.txt",exact:true});
  await expect(other).toBeVisible();await other.click({button:"right"});
  await expect(copy).toBeVisible();await page.screenshot({path:join(directory,"explorer-share.png")});await copy.click();
  await expect.poll(()=>page.evaluate(()=>navigator.clipboard.readText())).toBe("https://vscode.dev/github/fixture-reader/local-repo/blob/main/other.txt");
  const explorerClipboard=await page.evaluate(()=>navigator.clipboard.readText());
  expect(explorerClipboard).toBe("https://vscode.dev/github/fixture-reader/local-repo/blob/main/other.txt");
  await page.getByRole("tab",{name:"hello.txt",exact:true}).click({button:"right"});
  await expect(copy).toBeVisible();await page.screenshot({path:join(directory,"tab-share.png")});await copy.click();
  await expect.poll(()=>page.evaluate(()=>navigator.clipboard.readText())).toBe("https://vscode.dev/github/fixture-reader/local-repo/blob/main/hello.txt");
  const tabClipboard=await page.evaluate(()=>navigator.clipboard.readText());
  expect(tabClipboard).toBe("https://vscode.dev/github/fixture-reader/local-repo/blob/main/hello.txt");
  const requests=existsSync(join(directory,"requests.ndjson")) ? readFileSync(join(directory,"requests.ndjson"),"utf8").trim().split("\n").map(line=>JSON.parse(line)) : [];
  expect(requests.some(row=>row.method!=="GET" && row.path!=="/graphql")).toBe(false);
  expect(git("remote","get-url","origin")).toBe("https://github.com/fixture-reader/local-repo.git");
  expect(git("status","--porcelain")).toBe("");
  writeFileSync(join(directory,"outcome.json"),JSON.stringify({state,selection,editorClipboard,explorerClipboard,tabClipboard,requests,publishNotAttempted:true,gitStatus:git("status","--porcelain")},null,2));
});
