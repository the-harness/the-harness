import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { expect, test } from "./fixtures.ts";

const builtins = process.env.HARNESS_VSCODE_BUILTINS_DIR ?? "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";
test.skip(!["git/dist/main.js", "git-base/dist/extension.js", "github/dist/extension.js"].every(path => existsSync(join(builtins, path))), "Requires locally installed official GitHub and Git extensions");
let directory: string;
let requests: { method: string; path: string; query: string; body: unknown }[];
let refreshed = false;
const probe = `
const vscode = require("vscode");
exports.activate = context => {
  const changed = new vscode.EventEmitter();
  const session = {id:"fixture",accessToken:"fixture-only",account:{id:"701",label:"fixture-reader"},scopes:["repo","workflow"]};
  context.subscriptions.push(changed, vscode.authentication.registerAuthenticationProvider("github", "Local GitHub fixture", {
    onDidChangeSessions:changed.event, getSessions:async()=>[session], createSession:async()=>session, removeSession:async()=>{}
  }));
  context.subscriptions.push(vscode.commands.registerCommand("audit.github.prepare", async root => {
    await vscode.workspace.getConfiguration("github").update("branchProtection", false, vscode.ConfigurationTarget.Global);
    await vscode.workspace.getConfiguration("github").update("showAvatar", false, vscode.ConfigurationTarget.Global);
    const git = await vscode.extensions.getExtension("vscode.git").activate();
    const repo = await git.getAPI(1).openRepository(vscode.Uri.file(root));
    await repo.status();
    await vscode.extensions.getExtension("vscode.github").activate();
    return {root:repo.rootUri.fsPath,head:repo.state.HEAD};
  }));
};`;

test.use({
  webServerFromWorkspaceRoot: [async ({}, use) => {
    mkdirSync(resolve("temp/artifacts"),{recursive:true});
    directory = mkdtempSync(join(resolve("temp/artifacts"),"github-live-picker-"));
    requests=[];
    const bare=join(directory,"published.git");
    execFileSync("git",["init","--bare","--initial-branch=main",bare]);
    const repository=(name:string)=>({id:701,full_name:`fixture-reader/${name}`,name,description:"Local API fixture",stargazers_count:7,clone_url:`https://github.com/fixture-reader/${name}.git`,ssh_url:`git@github.com:fixture-reader/${name}.git`,default_branch:"main"});
    const server=createServer(async (req,res)=>{
      const url=new URL(req.url!,"http://localhost");
      let body=""; for await (const chunk of req) body+=chunk;
      const parsed=body ? JSON.parse(body) : null;
      requests.push({method:req.method!,path:url.pathname,query:url.search,body:parsed});
      writeFileSync(join(directory,"requests.json"),JSON.stringify(requests,null,2));
      let status=200, data:unknown;
      if(url.pathname==="/user" && req.method==="GET") data={login:"fixture-reader",id:701};
      else if(url.pathname==="/user/repos" && req.method==="GET") data=[repository("alpha"),repository("alpha"),repository("beta"),...(refreshed?[repository("refreshed")]:[])];
      else if(url.pathname==="/search/repositories") {
        const q=url.searchParams.get("q")!;
        data={items:q.includes("typo")?[]:q.includes("alpha")?[repository("alpha"),repository("alpha")]:[]};
      }
      else if(url.pathname==="/repos/fixture-reader/existing") data=repository("existing");
      else if(url.pathname.startsWith("/repos/")) {status=404;data={message:"Not Found"};}
      else if(url.pathname==="/user/repos" && req.method==="POST") data={...repository(parsed.name),clone_url:bare,ssh_url:bare,html_url:"http://127.0.0.1/local-published"};
      else if(url.pathname==="/graphql") data={data:{repository:null}};
      else {status=404;data={message:"Unexpected local route"};}
      res.writeHead(status,{"content-type":"application/json"}); res.end(JSON.stringify(data));
    });
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
    const routing=join(directory,"routing.cjs");
    writeFileSync(routing,`
const net=require("node:net");
const connect=net.Socket.prototype.connect;
net.Socket.prototype.connect=function(...args){
  const o=Array.isArray(args[0])?args[0][0]:args[0];
  const h=typeof o==="object"?o.host||o.hostname:typeof args[1]==="string"?args[1]:undefined;
  if(h && !["127.0.0.1","localhost","::1"].includes(h)) throw Error("External network prohibited");
  return connect.apply(this,args);
};
const fetch=globalThis.fetch;
globalThis.fetch=(input,options)=>{
  const url=new URL(typeof input==="string"?input:input.url||input);
  if(url.hostname==="api.github.com") return fetch(${JSON.stringify(origin)}+url.pathname+url.search,options);
  return fetch(input,options);
};`);
    const previous=process.env.NODE_OPTIONS, previousProtocols=process.env.GIT_ALLOW_PROTOCOL;
    process.env.NODE_OPTIONS=`${previous??""} --require=${routing}`;
    process.env.GIT_ALLOW_PROTOCOL="file";
    try {await use(false);}
    finally {
      if(previous===undefined) delete process.env.NODE_OPTIONS;else process.env.NODE_OPTIONS=previous;
      if(previousProtocols===undefined) delete process.env.GIT_ALLOW_PROTOCOL;else process.env.GIT_ALLOW_PROTOCOL=previousProtocols;
      server.closeAllConnections(); await new Promise<void>(resolve=>server.close(()=>resolve()));
      rmSync(directory, { recursive: true, force: true });
    }
  },{scope:"worker"}],
  launchOptions:{args:["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"]}
});

test("official GitHub live search, refresh, cancellation and local-only publish retry",async({page})=>{
  test.setTimeout(120_000);
  const workspace=join(directory,"workspace"),extensions=join(directory,"extensions");
  mkdirSync(workspace);mkdirSync(extensions);
  const git=(...args:string[])=>execFileSync("git",args,{cwd:workspace,encoding:"utf8"}).trim();
  git("init","-b","main");git("config","user.name","Fixture");git("config","user.email","fixture@example.invalid");
  writeFileSync(join(workspace,"README.md"),"Local disposable GitHub publish fixture\n");
  git("add","README.md");git("commit","-m","fixture");
  const initialHead=git("rev-parse","HEAD");
  for(const name of ["git-base","git","github"])cpSync(join(builtins,name),join(extensions,name),{recursive:true});
  const consumer=join(extensions,"probe");mkdirSync(consumer);
  writeFileSync(join(consumer,"package.json"),JSON.stringify({name:"github-live-probe",publisher:"audit",version:"1.0.0",main:"index.cjs",activationEvents:["onCommand:audit.github.prepare"]}));
  writeFileSync(join(consumer,"index.cjs"),probe);
  await page.goto("/");await expect(page.getByText("Search commands",{exact:true})).toBeVisible({timeout:40_000});
  await page.evaluate(async({workspace,extensions})=>(await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(workspace,extensions,true),{workspace,extensions});
  const active=()=>page.evaluate(async root=>(await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(root),workspace);
  await expect.poll(active).toBeTruthy();const host=(await active())!;
  const execute=(command:string,args:unknown[]=[])=>page.evaluate(async({host,command,args})=>(await import("/tests/vscode-virtual-workbench.fixture.ts")).execute(host,command,args),{host,command,args});
  await execute("audit.github.prepare",[workspace]);
  const input=page.getByRole("combobox");
  const row=(name:string)=>page.getByRole("option").filter({hasText:`fixture-reader/${name}`});
  const source=execute("git-base.api.getRemoteSources",[{providerName:"GitHub"}]);
  await expect(row("alpha")).toHaveCount(1);await expect(row("beta")).toBeVisible();
  await input.fill("typo-no-repository");
  await expect.poll(()=>requests.filter(r=>r.path==="/search/repositories" && r.query.includes("typo")).length).toBeGreaterThan(0);
  // Cached user repositories remain available while search has no matches.
  await input.fill("alpha");
  await expect.poll(()=>requests.filter(r=>r.path==="/search/repositories" && r.query.includes("alpha")).length).toBeGreaterThan(0);
  await expect(row("alpha")).toHaveCount(1);
  refreshed=true;await input.fill("");await expect(row("refreshed")).toBeVisible();
  await page.screenshot({path:join(directory,"remote-refreshed.png")});
  await page.keyboard.press("Escape");expect(await source).toBeUndefined();
  const selected=execute("git-base.api.getRemoteSources",[{providerName:"GitHub"}]);
  await expect(row("alpha")).toBeVisible();await row("alpha").click();
  expect(await selected).toBe("https://github.com/fixture-reader/alpha.git");
  await execute("github.publish");
  await expect(input).toHaveAttribute("placeholder","Repository Name");
  await page.keyboard.press("Escape");await expect(input).toHaveCount(0);
  expect(requests.filter(r=>r.method==="POST" && r.path==="/user/repos")).toHaveLength(0);
  expect(git("remote")).toBe("");
  await execute("github.publish");
  await expect(input).toHaveAttribute("placeholder","Repository Name");
  await input.fill("existing");
  const privateRow=()=>page.getByRole("option").filter({hasText:"Publish to GitHub private repository"});
  await expect(privateRow()).toBeVisible();await privateRow().click();
  await expect(page.getByText("GitHub repository already exists",{exact:false})).toBeVisible();
  await input.fill(" published local ");await expect(privateRow()).toBeVisible();
  await expect(privateRow()).toContainText("fixture-reader/published-local");
  await page.screenshot({path:join(directory,"publish-retry.png")});
  await privateRow().click();
  await expect.poll(()=>requests.filter(r=>r.path==="/user/repos" && r.method==="POST").length).toBe(1);
  await expect.poll(()=>{try{return execFileSync("git",["--git-dir",join(directory,"published.git"),"rev-parse","refs/heads/main"],{encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();}catch{return null;}}).toBe(initialHead);
  expect(git("remote","get-url","origin")).toBe(join(directory,"published.git"));
  expect(git("status","--porcelain")).toBe("");
  expect(requests.find(r=>r.method==="POST" && r.path==="/user/repos")?.body).toMatchObject({name:"published-local",private:true});
  writeFileSync(join(directory,"outcome.json"),JSON.stringify({initialHead,remote:git("remote","get-url","origin"),requests,gitStatus:git("status","--porcelain")},null,2));
});
