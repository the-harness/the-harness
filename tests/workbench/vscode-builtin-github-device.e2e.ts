import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { expect, test } from "./fixtures.ts";

const builtins = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ??
  process.env.HARNESS_VSCODE_BUILTINS_DIR ??
  "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";
const extension = "vscode.github-authentication";
const token = "fixture-device-token";
const code = "TEST-0174";
const consumer = `
const vscode = require("vscode");
exports.activate = context => {
  const changed = [];
  const id = "github-enterprise", scopes = ["read:user"];
  const summary = s => s && ({ id: s.id, account: s.account, scopes: s.scopes, tokenMatches: s.accessToken === "fixture-device-token" });
  context.subscriptions.push(
    vscode.authentication.onDidChangeSessions(e => changed.push(e.provider.id)),
    vscode.commands.registerCommand("audit.github", async (action, value) => {
      if (action === "configure") {
        await vscode.workspace.getConfiguration("github-enterprise").update("uri", value, vscode.ConfigurationTarget.Global);
        return vscode.workspace.getConfiguration("github-enterprise").get("uri");
      }
      if (action === "state") return {
        accounts: await vscode.authentication.getAccounts(id),
        silent: summary(await vscode.authentication.getSession(id, scopes, { silent: true })) || null,
        changed, pid: process.pid, telemetry: vscode.env.isTelemetryEnabled
      };
      if (action === "callback") return vscode.env.openExternal(vscode.Uri.parse(vscode.env.uriScheme + "://vscode.github-authentication/did-authenticate?nonce=unused-fixture-nonce"));
      try { return summary(await vscode.authentication.getSession(id, scopes, { createIfNone: true })); }
      catch (e) { return { error: String(e.message || e) }; }
    })
  );
};`;

test.use({
  webServerFromWorkspaceRoot: [async ({}, use) => {
    const directory = mkdtempSync(join(resolve("temp/artifacts"), "github-device-server-"));
    const key = join(directory, "key");
    writeFileSync(key, randomBytes(32));
    const guard = join(directory, "loopback.cjs");
    writeFileSync(guard, `
const net = require("node:net");
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const hostname = typeof options === "object" ? options.host || options.hostname : typeof args[1] === "string" ? args[1] : undefined;
  if (hostname && !["127.0.0.1", "localhost", "::1"].includes(hostname)) throw Error("External network disabled for local GitHub fixture");
  return connect.apply(this, args);
};`);
    const previousOptions = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = `${previousOptions ?? ""} --require=${guard}`;
    const previous = process.env.HARNESS_SECRET_STORAGE_KEY_FILE;
    process.env.HARNESS_SECRET_STORAGE_KEY_FILE = key;
    try { await use(false); }
    finally {
      if (previousOptions === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = previousOptions;
      if (previous === undefined) delete process.env.HARNESS_SECRET_STORAGE_KEY_FILE;
      else process.env.HARNESS_SECRET_STORAGE_KEY_FILE = previous;
      rmSync(directory, { recursive: true, force: true });
    }
  }, { scope: "worker" }],
  launchOptions: { args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"] } });
test("official GitHub Enterprise device sign-in, cancellation, restart and sign-out", async ({ page, context, baseURL }) => {
  test.setTimeout(180_000);
  const installed = join(builtins, "github-authentication");
  test.skip(!existsSync(join(installed, "dist/extension.js")), "Requires the installed GitHub authentication extension");
  const root = resolve("temp/artifacts");
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(join(root, "github-device-"));
  const workspace = join(directory, "workspace");
  const extensions = join(directory, "extensions");
  const consumerDir = join(extensions, "consumer");
  mkdirSync(workspace);
  mkdirSync(consumerDir, { recursive: true });
  cpSync(installed, join(extensions, "github-authentication"), { recursive: true });
  writeFileSync(join(consumerDir, "package.json"), JSON.stringify({ name:"consumer", publisher:"audit", version:"1.0.0", main:"index.cjs", activationEvents:["onCommand:audit.github"] }));
  writeFileSync(join(consumerDir, "index.cjs"), consumer);
  const report: Record<string, unknown> = { extension, vscodeVersion: JSON.parse(readFileSync(join(builtins,"../package.json"),"utf8")).version };
  const requests: string[] = [];
  const save = () => writeFileSync(join(directory, "report.json"), JSON.stringify({ ...report, requests }, null, 2));
  let verified = false;
  let origin: string;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, origin);
    requests.push(req.method + " " + url.pathname);
    save();
    const json = (value: unknown, status = 200) => { res.writeHead(status, {"Content-Type":"application/json"}); res.end(JSON.stringify(value)); };
    if (req.method === "POST" && url.pathname === "/login/device/code" && url.searchParams.get("scope") === "read:user")
      return json({ device_code: "fixture-device", user_code: code, verification_uri: origin + "/verify", interval: 1, expires_in: 120 });
    if (req.method === "GET" && url.pathname === "/verify") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end('<form method="post"><label>Device code <input name="code"></label><button>Authorize fixture account</button></form>');
    }
    if (req.method === "POST" && url.pathname === "/verify") {
      let body = "";
      for await (const chunk of req) body += chunk;
      verified = new URLSearchParams(body).get("code") === code;
      return json({ verified }, verified ? 200 : 400);
    }
    if (req.method === "POST" && url.pathname === "/login/oauth/access_token" && url.searchParams.get("device_code") === "fixture-device")
      return json(verified ? { access_token: token, token_type: "bearer", scope: "read:user" } : { error: "authorization_pending" });
    if (req.method === "GET" && url.pathname === "/api/v3/user" && req.headers.authorization?.endsWith(" " + token))
      return json({ login: "fixture-reader", id: 701 });
    return json({error:"unexpected request"}, 404);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = "http://127.0.0.1:" + (server.address() as {port:number}).port;
  await context.grantPermissions(["clipboard-read","clipboard-write"], { origin: baseURL });
  try {
    await page.goto("/", {waitUntil:"domcontentloaded"});
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible({timeout:40_000});
    await page.evaluate(async ({workspace, extensions}) => {
      await (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(workspace, extensions, true);
    }, { workspace, extensions });
    report.scanned = true; save();
    const active = () => page.evaluate(async root => (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(root), workspace);
    await expect.poll(active).toBeTruthy();
    let host = (await active())!;
    const execute = (command: string, args: unknown[]) => page.evaluate(async ({host, command, args}) =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).execute(host, command, args), {host, command, args});
    const audit = (action: string, value?: string) => execute("audit.github", value ? [action,value] : [action]);
    report.activeHost = host; save();
    expect(await audit("configure",origin)).toBe(origin);
    report.configured = true; save();
    const initial = await audit("state");
    report.initial = initial;
    save();
    expect(initial).toMatchObject({ accounts: [], silent: null, telemetry: false });
    expect(await audit("callback")).toBe(true);
    report.unsolicitedCallbackDispatched = true;
    save();
    async function startLogin() {
      const pending = audit("login").then(value => { report.lastLoginResult = value; save(); return value; });
      const dialog = page.getByRole("alertdialog");
      await Promise.race([
        expect(dialog.getByText("Your Code: " + code)).toBeVisible({ timeout: 7000 }),
        pending.then(result => { throw new Error("Login returned before the device prompt: " + JSON.stringify(result)); })
      ]);
      return { pending, dialog };
    }
    const cancelled = await startLogin();
    await page.screenshot({path:join(directory,"device-code.png")});
    await cancelled.dialog.getByRole("button", {name:"Cancel"}).click();
    await page.getByRole("button", {name:"No", exact:true}).click();
    expect(await cancelled.pending).toMatchObject({error: expect.stringMatching(/cancel/i)});
    report.cancelled = await audit("state");
    save();
    expect(report.cancelled).toMatchObject({ accounts: [], silent: null });
    expect(requests).toEqual(["POST /login/device/code"]);
    const attempt = await startLogin();
    const opened = context.waitForEvent("page");
    await attempt.dialog.getByRole("button", { name: "Copy & Continue to Browser" }).click();
    const verification = await opened;
    await expect(verification).toHaveURL(origin + "/verify");
    await expect.poll(() => requests.includes("POST /login/oauth/access_token")).toBe(true);
    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboard).toBe(code);
    await verification.getByLabel("Device code").fill(clipboard);
    await verification.getByRole("button", { name: "Authorize fixture account" }).click();
    const session = await attempt.pending;
    expect(session).toMatchObject({ account: { id: "701", label: expect.stringContaining("fixture-reader") }, scopes: ["read:user"], tokenMatches: true });
    report.signedIn = await audit("state");
    save();
    expect(report.signedIn).toMatchObject({ accounts: [session.account], silent: session, changed: expect.arrayContaining(["github-enterprise"]) });
    await verification.close();
    async function restart() {
      await page.reload();
      await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
      await expect.poll(active).toBeTruthy();
      host = (await active())!;
      return await audit("state");
    }
    const restored = await restart();
    report.restored = restored;
    save();
    expect(restored.pid).not.toEqual(initial.pid);
    expect(restored).toMatchObject({accounts:[session.account], silent:session});
    await execute("__auth.removeSession.github-enterprise", [session.id]);
    const removed = await audit("state");
    expect(removed).toMatchObject({ accounts: [], silent: null });
    report.removed = removed;
    const end = await restart();
    report.afterSignoutRestart = end;
    save();
    expect(end.pid).not.toEqual(restored.pid);
    expect(end).toMatchObject({accounts:[], silent:null});
    expect(requests.filter(request => request === "POST /login/device/code")).toHaveLength(2);
  } finally {
    save();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(directory, { recursive: true, force: true });
  }
});
