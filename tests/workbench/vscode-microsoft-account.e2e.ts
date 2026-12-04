import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startMicrosoftIdentityFixture } from "../helpers/microsoft-identity.ts";
import { expect, test as base, type BrowserContext, type Page } from "./fixtures.ts";

const builtins = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ??
  process.env.HARNESS_VSCODE_BUILTINS_DIR ??
  "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";
const installed = join(builtins, "microsoft-authentication");

const artifacts = join(import.meta.dirname, "../../temp/artifacts");
let root: string;
let previousKey: string | undefined;
let idp: Awaited<ReturnType<typeof startMicrosoftIdentityFixture>>;
const test = base.extend({
  webServerFromWorkspaceRoot: [async ({}, use) => {
    idp = await startMicrosoftIdentityFixture();
    mkdirSync(artifacts, { recursive: true });
    root = mkdtempSync(join(artifacts, "microsoft-account-ui-"));
    previousKey = process.env.HARNESS_SECRET_STORAGE_KEY_FILE;
    process.env.HARNESS_SECRET_STORAGE_KEY_FILE = join(root, "temporary.key");
    writeFileSync(process.env.HARNESS_SECRET_STORAGE_KEY_FILE, randomBytes(32), {mode: 0o600});
    try { await use(true); }
    finally {
      await idp.close();
      if (previousKey === undefined) delete process.env.HARNESS_SECRET_STORAGE_KEY_FILE;
      else process.env.HARNESS_SECRET_STORAGE_KEY_FILE = previousKey;
      rmSync(join(root, "temporary.key"), { force: true });
    }
  }, {scope: "worker", option: true}],
});

test.skip(!existsSync(join(installed, "package.json")), "Microsoft authentication extension is not installed");
test.setTimeout(150_000);

async function openAccountWorkbench(page: Page, context: BrowserContext) {
  const runDirectory = mkdtempSync(join(root, "scenario-"));
  const note = (line: string) => writeFileSync(join(runDirectory, "steps.log"), line + "\n", {flag:"a"});
  const workspace = join(runDirectory, "workspace");
  const extensions = join(runDirectory, "extensions");
  const provider = join(extensions, "microsoft-authentication");
  const probe = join(extensions, "account-probe");
  mkdirSync(workspace);
  mkdirSync(provider, { recursive: true });
  mkdirSync(probe);
  for (const entry of readdirSync(installed)) symlinkSync(join(installed, entry), join(provider, entry));
  writeFileSync(join(probe, "package.json"), JSON.stringify({
    publisher: "audit", name: "account-probe", version: "1.0.0", main: "probe.cjs",
    activationEvents: ["onCommand:accountProbe.initialize"],
  }));
  writeFileSync(join(probe, "probe.cjs"), `
    const v = require("vscode");
    exports.activate = ({subscriptions}) => {
      let completion, interactiveToken;
      const events = [];
      const scopes = ["User.Read"];
      const summarize = session => session ? {id:session.id, account:session.account, scopes:session.scopes, hasToken:!!session.accessToken} : null;
      function register(id, run) { subscriptions.push(v.commands.registerCommand("accountProbe." + id, run)); }
      register("initialize", async () => {
        await v.workspace.getConfiguration("microsoft-authentication").update("implementation", "msal-no-broker", v.ConfigurationTarget.Global);
        await v.extensions.getExtension("vscode.microsoft-authentication").activate();
        subscriptions.push(v.authentication.onDidChangeSessions(({provider}) => events.push(provider.id)));
        return v.workspace.getConfiguration("microsoft-authentication").get("implementation");
      });
      register("pid", () => process.pid);
      register("state", async () => ({
        accounts: await v.authentication.getAccounts("microsoft"),
        silent: summarize(await v.authentication.getSession("microsoft", scopes, {silent:true})),
        events
      }));
      register("reusesInteractiveToken", async () => {
        const cached = await v.authentication.getSession("microsoft", scopes, { silent: true });
        return !!cached && cached.accessToken === interactiveToken;
      });
      register("start", () => {
        completion = undefined;
        void v.authentication.getSession("microsoft", scopes, {createIfNone:true})
          .then(session => {
            interactiveToken = session.accessToken;
            completion = {session:summarize(session)};
          }, error => completion = {error:String(error)});
      });
      register("completion", () => completion ?? null);
    };
  `);
  await context.route(url => !["127.0.0.1", "localhost", "::1"].includes(url.hostname), route => route.abort());
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  note("open workbench");
  page.on("pageerror", error => note(error.message));
  await page.goto("/", {waitUntil: "domcontentloaded"});
  await expect(page.getByText("Search commands", { exact: true })).toBeVisible({timeout: 45_000});
  note("scan extensions and open workspace");
  await page.evaluate(async ({ workspace, extensions }) => {
    await (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(workspace, extensions);
  }, { workspace, extensions });
  note("resolve active host");
  const activeHost = () => page.evaluate(async () =>
    (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost());
  await expect.poll(activeHost, {timeout: 15_000}).toBeTruthy();
  let sessionId = (await activeHost())!;
  const execute = (command: string, ...args: unknown[]) => page.evaluate(async ({sessionId, command, args}) =>
    (await import("/tests/vscode-virtual-workbench.fixture.ts")).execute(sessionId, command, args), {sessionId, command, args});
  const run = (command: string) => execute("accountProbe." + command);
  note("initialize provider");
  expect(await run("initialize")).toBe("msal-no-broker");
  note("provider ready");
  const dialog = page.getByRole("alertdialog").filter({ hasText: /one-time code/i });
  async function expectDeviceDialog() {
    note("start device sign-in");
    await run("start");
    await expect.poll(async () => {
      if (await dialog.isVisible()) return "device code";
      const outcome = await run("completion");
      if (outcome) writeFileSync(join(runDirectory, "early-outcome.json"), JSON.stringify(outcome, null, 2));
      return outcome;
    }, {timeout: 20_000}).toBe("device code");
  }
  const restart = async () => {
    await page.reload();
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
    await expect.poll(activeHost).toBeTruthy();
    sessionId = (await activeHost())!;
    await run("initialize");
  };
  return { dialog, expectDeviceDialog, execute, run, runDirectory, restart };
}

test("the installed Microsoft authentication provider opens device sign-in from the workbench", async ({ page, context }) => {
  const { expectDeviceDialog, run } = await openAccountWorkbench(page, context);
  expect(await run("state")).toEqual({ accounts: [], silent: null, events: [] });
  await expectDeviceDialog();
});

test("the installed Microsoft provider handles device sign-in, cancellation and sign-out with the local identity fixture", async ({ page, context }) => {
  const { dialog, expectDeviceDialog, execute, run, runDirectory, restart } = await openAccountWorkbench(page, context);
  const emptyState = { accounts: [], silent: null, events: [] };
  expect(await run("state")).toEqual(emptyState);
  const cancel = async () => {
    await expect.poll(() => run("completion")).toMatchObject({ error: expect.stringMatching(/cancel/i) });
    expect(await run("state")).toEqual(emptyState);
  };

  await expectDeviceDialog();
  await page.screenshot({ path: join(runDirectory, "01-official-device-code-dialog.png") });
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await cancel();

  const progress = page.getByRole("progressbar", { name: /one-time code/i });
  const continueSignIn = async () => {
    await expectDeviceDialog();
    const code = (await dialog.getByRole("heading").innerText()).match(/Your Code: (\S+)/)![1]!;
    const opened = context.waitForEvent("page");
    await dialog.getByRole("button", { name: "Copy & Continue to Microsoft" }).click();
    const verification = await opened;
    await verification.waitForURL(idp.origin + "/verify");
    await verification.bringToFront();
    expect(await verification.evaluate(() => navigator.clipboard.readText())).toBe(code);
    await expect(progress).toBeVisible();
    return { code, verification };
  };

  const pending = await continueSignIn();
  await page.bringToFront();
  await page.screenshot({ path: join(runDirectory, "02-official-device-code-progress.png") });
  await page.getByRole("button", { name: /Cancel .*one-time code/i }).click();
  await cancel();
  await expect(progress).toHaveCount(0);
  await pending.verification.close();

  const { code, verification } = await continueSignIn();
  await verification.getByLabel("Device code").fill(code);
  await verification.getByRole("button", { name: "Approve" }).click();
  await expect(verification.getByText("Approved", { exact: true })).toBeVisible();
  await verification.screenshot({ path: join(runDirectory, "03-local-approval.png") });
  await expect.poll(() => run("completion"), { timeout: 15_000 }).toMatchObject({
    session: { account: { label: idp.accountLabel }, scopes: ["User.Read"], hasToken: true },
  });
  const { session } = await run("completion") as { session: { id: string; account: { id: string; label: string } } };
  const devices = () => idp.requests.filter(request => request.path.endsWith("/devicecode")).length;
  const issued = () => idp.requests.filter(request => request.path.endsWith("/token") && request.status === 200).length;
  const exchanges = [devices(), issued()];
  expect(await run("reusesInteractiveToken")).toBe(true);
  const signedIn = await run("state");
  expect(signedIn).toMatchObject({ accounts: [session.account], silent: session, events: expect.arrayContaining(["microsoft"]) });
  expect([devices(), issued()]).toEqual(exchanges);
  await expect(progress).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  const originalPid = await run("pid");
  await restart();
  const restoredPid = await run("pid");
  expect(restoredPid).not.toBe(originalPid);
  const afterRestart = await run("state");
  expect(afterRestart).toMatchObject({ accounts: [session.account], silent: session });
  await page.screenshot({ path: join(runDirectory, "04-restored-workbench.png") });
  await execute("__auth.removeSession.microsoft", session.id);
  await expect.poll(() => run("state")).toMatchObject({
    accounts: [], silent: null, events: expect.arrayContaining(["microsoft"]),
  });
  await restart();
  expect(await run("pid")).not.toBe(restoredPid);
  expect(await run("state")).toMatchObject({accounts: [], silent: null});
  writeFileSync(join(runDirectory, "outcome.json"), JSON.stringify({
    localIdentityFixture: true, canceledDialog: true, canceledPendingApproval: true, signedIn,
    originalPid, restoredPid, signedOutRestartPid: await run("pid"), afterRestart, reusedSameAccessToken: true, afterProviderSignOut: await run("state"), requests: idp.requests,
  }, null, 2));
});
