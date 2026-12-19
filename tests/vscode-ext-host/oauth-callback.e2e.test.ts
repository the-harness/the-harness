import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";
import { readExtensionManifest } from "../../packages/vscode-ext-host/src/manifest.ts";
import { createMainThreadCommands } from "../../packages/vscode-ext-host/src/main-thread/commands.ts";
import { serveUriCallback } from "../../packages/vscode-ext-host/src/uri-callbacks.ts";
import { createExtensionHostFixture, useFixtureExtensionSecrets } from "../helpers/extension-host.ts";

const builtinGithubAuth = join(
  process.env.HARNESS_VSCODE_BUILTINS_DIR ??
    "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions",
  "github-authentication",
);

const oauthExtSource = String.raw`
const vscode = require("vscode");
exports.activate = (context) => {
  let resolveCallback;
  const received = new Promise((resolve) => {
    resolveCallback = resolve;
  });
  context.subscriptions.push(
    vscode.window.registerUriHandler({
      handleUri(uri) {
        resolveCallback(uri.toString(true));
      },
    }),
    vscode.commands.registerCommand("oauth.resolveExternal", async (raw) => {
      const uri = await vscode.env.asExternalUri(vscode.Uri.parse(raw));
      return uri.toString(true);
    }),
    vscode.commands.registerCommand("oauth.waitForCallback", () => received),
    vscode.commands.registerCommand("oauth.githubExtKind", () =>
      vscode.extensions.getExtension("vscode.github-authentication")?.extensionKind,
    ),
    vscode.commands.registerCommand("oauth.triggerGithubLogin", () =>
      vscode.authentication.getSession("github", ["read:user"], { createIfNone: true }).catch((err) => ({
        error: err instanceof Error ? err.message : String(err),
      })),
    ),
  );
};
`;

it("resolves asExternalUri to HTTP callback and delivers OAuth redirect to registerUriHandler", async () => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "vscode-oauth-uri-"));
  const extDir = join(root, "acme-oauth");
  mkdirSync(extDir, { recursive: true });
  writeFileSync(
    join(extDir, "package.json"),
    JSON.stringify({
      publisher: "acme",
      name: "oauth",
      version: "1.0.0",
      main: "./extension.cjs",
      activationEvents: ["*"],
    }),
  );
  writeFileSync(join(extDir, "extension.cjs"), oauthExtSource);

  const fixture = await createExtensionHostFixture();
  const host = fixture.service;
  const sessionId = "0123456789abcdef0123456789abcdef";
  const unsubscribe = host.onMainThreadCall(async (_id, method, _args, requestId) => {
    if (requestId) host.resolveMainCall(requestId, method === "memento.load" ? {} : undefined);
  });

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const prefix = "/api/vscode-uri-callback/";
    if (url.pathname.startsWith(prefix)) {
      req.url = `${url.pathname.slice(prefix.length - 1)}${url.search}`;
      void serveUriCallback(host, req, res);
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  try {
    const manifest = await readExtensionManifest(extDir);
    expect(manifest).not.toBeNull();
    await host.registerExtension(manifest!);

    await host.startSession(sessionId, [root], {
      storageRoot: join(root, "storage"),
      uriCallbackBase: `http://127.0.0.1:${port}/api/vscode-uri-callback/${sessionId}/`,
    });
    await host.activateByEvent(sessionId, "*");

    const externalUrl = await host.executeCommand<string>(
      sessionId,
      "oauth.resolveExternal",
      "harness://acme.oauth/did-authenticate?nonce=abc123",
    );
    expect(externalUrl).toBe(
      `http://127.0.0.1:${port}/api/vscode-uri-callback/${sessionId}/acme.oauth/did-authenticate?nonce=abc123`,
    );

    const callbackPromise = host.executeCommand<string>(sessionId, "oauth.waitForCallback");
    const response = await fetch(`${externalUrl}&code=mock-code&state=s1`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Authorization Complete");

    const deliveredUri = await callbackPromise;
    expect(deliveredUri).toBe(
      "harness://acme.oauth/did-authenticate?nonce=abc123&code=mock-code&state=s1",
    );
  } finally {
    server.close();
    unsubscribe();
    await fixture.dispose(sessionId);
    rmSync(root, { recursive: true, force: true });
  }
});

it.skipIf(!existsSync(join(builtinGithubAuth, "package.json")))(
  "selects LocalServerFlow for official vscode.github-authentication and handles loopback callback",
  async () => {
    const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
    mkdirSync(artifacts, { recursive: true });
    const root = mkdtempSync(join(artifacts, "vscode-oauth-github-"));
    const extDir = join(root, "acme-oauth");
    mkdirSync(extDir, { recursive: true });
    writeFileSync(
      join(extDir, "package.json"),
      JSON.stringify({
        publisher: "acme",
        name: "oauth",
        version: "1.0.0",
        main: "./extension.cjs",
        activationEvents: ["*"],
      }),
    );
    writeFileSync(join(extDir, "extension.cjs"), oauthExtSource);

    const fixture = await createExtensionHostFixture();
    await useFixtureExtensionSecrets(fixture);
    const host = fixture.service;
    const sessionId = "fedcba9876543210fedcba9876543210";

    let resolveOpenedUrl!: (url: string) => void;
    const openedUrlPromise = new Promise<string>((resolve) => {
      resolveOpenedUrl = resolve;
    });

    const authProviders = new Map<string, string>();
    const mainCommands = createMainThreadCommands({
      has: () => false,
      execute: async () => undefined,
    });
    const unsubscribe = host.onMainThreadCall(async (sid, method, args, requestId) => {
      try {
        let result: unknown = undefined;
        if (method === "memento.load") result = {};
        else if (method === "workspace.getConfiguration") result = {};
        else if (method === "commands.execute") {
          result = await mainCommands.execute(String(args[0]), (args[1] as unknown[]) ?? []);
        } else if (method === "auth.registerProvider") {
          authProviders.set(String(args[0]), sid);
        } else if (method === "auth.getSession") {
          const [providerId, scopes, options] = args as [string, string[], Record<string, unknown>];
          const providerSession = authProviders.get(providerId);
          if (providerSession && options?.createIfNone) {
            result = await host.executeCommand(providerSession, `__auth.createSession.${providerId}`, scopes, {});
          }
        } else if (method === "env.openExternal") {
          resolveOpenedUrl(String(args[0]));
          result = true;
        }
        if (requestId) host.resolveMainCall(requestId, result);
      } catch (error) {
        if (requestId) host.rejectMainCall(requestId, error);
      }
    });

    try {
      const helperManifest = await readExtensionManifest(extDir);
      const githubManifest = await readExtensionManifest(builtinGithubAuth);
      expect(helperManifest).not.toBeNull();
      expect(githubManifest).not.toBeNull();
      await host.registerExtension(helperManifest!);
      await host.registerExtension(githubManifest!);

      await host.startSession(sessionId, [root], {
        storageRoot: join(root, "storage"),
        uriCallbackBase: `http://127.0.0.1:2248/api/vscode-uri-callback/${sessionId}/`,
      });
      await host.activateByEvent(sessionId, "*");

      const extKind = await host.executeCommand<number>(sessionId, "oauth.githubExtKind");
      expect(extKind).toBe(1);

      // Start login (do not await yet; it waits for the loopback callback)
      const loginPromise = host.executeCommand(sessionId, "oauth.triggerGithubLogin");

      const signinUrl = await openedUrlPromise;
      const parsedSignin = new URL(signinUrl);
      expect(parsedSignin.hostname).toBe("127.0.0.1");
      expect(parsedSignin.pathname).toBe("/signin");
      const nonce = parsedSignin.searchParams.get("nonce");
      expect(nonce).toBeTruthy();

      // Verify /signin redirects to GitHub OAuth authorize with a valid state parameter
      const signinRes = await fetch(signinUrl, { redirect: "manual" });
      expect(signinRes.status).toBe(302);
      const authorizeLocation = signinRes.headers.get("location")!;
      expect(authorizeLocation).toContain("https://github.com/login/oauth/authorize");
      const state = new URL(authorizeLocation).searchParams.get("state");
      expect(state).toBeTruthy();

      // Deliver a mock OAuth callback to the loopback server and confirm it redirects cleanly
      const callbackUrl = `http://127.0.0.1:${parsedSignin.port}/callback?code=mock-code&state=${encodeURIComponent(state!)}&nonce=${encodeURIComponent(nonce!)}`;
      const callbackRes = await fetch(callbackUrl, { redirect: "manual" });
      expect(callbackRes.status).toBe(302);
      expect(callbackRes.headers.get("location")).toContain("app_name=Harness");

      // Avoid waiting on network token exchange for the mock code; clean up session immediately.
      void loginPromise.catch(() => {});
    } finally {
      unsubscribe();
      await fixture.dispose(sessionId);
      rmSync(root, { recursive: true, force: true });
    }
  },
  25_000,
);
