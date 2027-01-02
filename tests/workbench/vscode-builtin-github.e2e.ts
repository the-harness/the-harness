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
  context.subscriptions.push(vscode.commands.registerCommand("audit.github.manifest", async (root, head) => {
    const file = vscode.Uri.file(root + "/hello.txt"), uri = vscode.Uri.file(root);
    const result = [];
    for (const [id, args] of [
      ["github.copyVscodeDevLink", [{uri:file,lineNumber:1}]],
      ["github.copyVscodeDevLinkFile", [file]],
      ["github.copyVscodeDevLinkWithoutRange", [file]],
      ["github.openOnVscodeDev", []],
      ["github.graph.openOnGitHub", [{rootUri:uri},{id:head}]],
      ["github.timeline.openOnGitHub", [{id:head},file]],
      ["github.createPullRequest", [true,{worktreePath:root}]],
      ["github.openPullRequest", [undefined,{worktreePath:root}]]
    ]) {
      const value = await vscode.commands.executeCommand(id,...args);
      result.push({id,value,clipboard:id.includes("copyVscode")?await vscode.env.clipboard.readText():undefined});
    }
    return result;
  }));
  context.subscriptions.push(vscode.commands.registerCommand("audit.github.actions", async () => {
    const base = await vscode.extensions.getExtension("vscode.git-base").activate();
    const actions = await base.getAPI(1).getRemoteSourceActions("https://github.com/fixture-reader/local-repo.git");
    return actions.map(action => ({label:action.label,icon:action.icon}));
  }));
  context.subscriptions.push(vscode.commands.registerCommand("audit.github.link", async (root, command) => {
    return await vscode.commands.executeCommand(command, vscode.Uri.file(root + "/hello.txt"));
  }));
};`;

test.use({
  webServerFromWorkspaceRoot: [async ({}, use) => {
    mkdirSync(resolve("temp/artifacts"), {recursive:true});
    directory = mkdtempSync(join(resolve("temp/artifacts"), "github-extension-"));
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

test("official GitHub manifest command paths with captured external targets", async ({page,context,baseURL}) => {
  test.setTimeout(120_000);
  test.skip(!existsSync(join(builtins,"github/dist/extension.js")), "Requires official GitHub extension");
  const workspace=join(directory,"workspace"), extensions=join(directory,"extensions");
  mkdirSync(workspace); mkdirSync(extensions);
  const git=(...args:string[])=>execFileSync("git",args,{cwd:workspace,encoding:"utf8"}).trim();
  git("init","-b","main"); git("config","user.name","Fixture"); git("config","user.email","fixture@example.invalid");
  writeFileSync(join(workspace,"hello.txt"),"fixture text\n"); git("add","hello.txt"); git("commit","-m","fixture");
  git("remote","add","origin","https://github.com/fixture-reader/local-repo.git");
  git("update-ref","refs/remotes/origin/main","HEAD"); git("branch","--set-upstream-to=origin/main","main");
  for (const name of ["git-base","git","github"]) cpSync(join(builtins,name),join(extensions,name),{recursive:true});
  const consumer=join(extensions,"probe"); mkdirSync(consumer);
  writeFileSync(join(consumer,"package.json"),JSON.stringify({name:"github-probe",publisher:"audit",version:"1.0.0",main:"index.cjs",activationEvents:["onCommand:audit.github.prepare"]}));
  writeFileSync(join(consumer,"index.cjs"),probe);
  await context.grantPermissions(["clipboard-read","clipboard-write"],{origin:baseURL});
  await page.addInitScript(() => {
    (globalThis as any).__capturedExternalUrls = [];
    window.open = (url) => { (globalThis as any).__capturedExternalUrls.push(String(url)); return null; };
  });
  await page.goto("/"); await expect(page.getByText("Search commands",{exact:true})).toBeVisible({timeout:40_000});
  await page.evaluate(async ({workspace,extensions})=>(await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(workspace,extensions,true),{workspace,extensions});
  const active=()=>page.evaluate(async root=>(await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(root),workspace);
  await expect.poll(active).toBeTruthy(); const host=(await active())!;
  const execute=(command:string,args:unknown[]=[])=>page.evaluate(async ({host,command,args})=>(await import("/tests/vscode-virtual-workbench.fixture.ts")).execute(host,command,args),{host,command,args});
  const state=await execute("audit.github.prepare",[workspace]);
  writeFileSync(join(directory,"repository.json"),JSON.stringify(state,null,2));
  const head=git("rev-parse","HEAD");
  const results=await execute("audit.github.manifest",[workspace,head]) as {id:string;clipboard?:string;value?:unknown}[];
  const expected={
    "github.copyVscodeDevLink":"https://vscode.dev/github/fixture-reader/local-repo/blob/main/hello.txt#L1",
    "github.copyVscodeDevLinkFile":"https://vscode.dev/github/fixture-reader/local-repo/blob/main",
    "github.copyVscodeDevLinkWithoutRange":"https://vscode.dev/github/fixture-reader/local-repo/blob/main/hello.txt"
  };
  for(const [id,url] of Object.entries(expected)) expect(results.find(row=>row.id===id)?.clipboard).toBe(url);
  expect(results.find(row=>row.id==="github.openOnVscodeDev")?.value).toMatchObject({scheme:"https",authority:"vscode.dev",path:"/github/fixture-reader/local-repo/blob/main"});
  await expect.poll(()=>page.evaluate(()=>(globalThis as any).__capturedExternalUrls.length)).toBe(4);
  const externalUrls=await page.evaluate(()=>(globalThis as any).__capturedExternalUrls);
  expect(externalUrls).toEqual([
    `https://github.com/fixture-reader/local-repo/commit/${head}`,
    `https://github.com/fixture-reader/local-repo/commit/${head}`,
    "https://github.com/fixture-reader/local-repo/compare/main?expand=1",
    "https://github.com/fixture-reader/local-repo/pull/17"
  ]);
  await page.screenshot({path:join(directory,"command-workbench.png")});
  const requests=existsSync(join(directory,"requests.ndjson")) ? readFileSync(join(directory,"requests.ndjson"),"utf8").trim().split("\n").map(line=>JSON.parse(line)) : [];
  expect(requests.some(row=>row.method!=="GET" && row.path!=="/graphql")).toBe(false);
  expect(git("remote","get-url","origin")).toBe("https://github.com/fixture-reader/local-repo.git");
  expect(git("status","--porcelain")).toBe("");
  writeFileSync(join(directory,"outcome.json"),JSON.stringify({state,results,externalUrls,requests,publishNotAttempted:true,gitStatus:git("status","--porcelain")},null,2));
});
