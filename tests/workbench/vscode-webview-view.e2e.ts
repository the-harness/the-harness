import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("registered webview views exchange messages, restore state and cancel resolution on close", async ({
  page,
}) => {
  const artifacts = join(process.cwd(), "temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "vscode-webview-view-"));
  let started: { workspaceId: string; sessionId: string } | undefined;
  try {
    const extensionsDir = join(root, "extensions");
    const extension = join(extensionsDir, "probe");
    mkdirSync(extension, { recursive: true });
    writeFileSync(
      join(extension, "package.json"),
      JSON.stringify({
        publisher: "harness",
        name: "webview-view-probe",
        version: "1.0.0",
        main: "extension.cjs",
        activationEvents: ["onStartupFinished"],
        contributes: {
          views: { explorer: [{ id: "harness.probeWebview", name: "Probe", type: "webview" }] },
        },
      }),
    );
    writeFileSync(
      join(extension, "probe.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><rect width="12" height="12" fill="blue"/></svg>',
    );
    const script = `
      const api = acquireVsCodeApi();
      const counter = document.getElementById("count");
      let count = api.getState()?.count ?? 0;
      counter.textContent = count;
      addEventListener("message", () => {
        api.setState({ count: ++count });
        counter.textContent = count;
        api.postMessage(count);
      });
    `;
    writeFileSync(
      join(extension, "extension.cjs"),
      `
        const vscode = require("vscode");
        exports.activate = context => {
          const viewId = "harness.probeWebview";
          const resolved = [], visibility = [], replies = [];
          let current, disposed = 0, canceled = 0;
          context.subscriptions.push(vscode.window.registerWebviewViewProvider(viewId, {
            async resolveWebviewView(view, contextState, token) {
              current = view;
              resolved.push({
                type: view.viewType,
                visible: view.visible,
                context: contextState.state ?? null,
                canCancel: typeof token.onCancellationRequested === "function",
              });
              view.title = "Probe view";
              view.onDidChangeVisibility(() => visibility.push(view.visible));
              view.onDidDispose(() => disposed++);
              view.webview.onDidReceiveMessage(message => replies.push(message));
              view.webview.options = { enableScripts: true, localResourceRoots: [context.extensionUri] };
              const icon = view.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "probe.svg"));
              view.webview.html =
                '<p id="count"></p><img id="asset" src="' + icon + '">' +
                '<script>' + ${JSON.stringify(script)} + '</script>';
              if (resolved.length === 2) {
                await new Promise(resolve => token.onCancellationRequested(() => {
                  canceled++;
                  resolve();
                }));
              }
            },
          }));
          context.subscriptions.push(vscode.commands.registerCommand("harness.webviewView.probe", action => {
            if (action === "post") return current.webview.postMessage("increment");
            if (action === "show") current.show();
            if (action === "focus") return vscode.commands.executeCommand(viewId + ".focus");
            if (action === "state") return { resolved, visibility, replies, disposed, canceled };
          }));
        };
      `,
    );

    await page.goto("/");
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
    started = await page.evaluate(
      async ({ root, extensionsDir }) => {
        const fixture = await import("/tests/vscode-webview-view.fixture.ts");
        return fixture.start(root, extensionsDir);
      },
      { root, extensionsDir },
    );
    await expect
      .poll(() =>
        page.evaluate(async () => (await import("/tests/vscode-webview-view.fixture.ts")).ready()),
      )
      .toBe(true);
    const probe = (action: string) =>
      page.evaluate(
        async (action) => (await import("/tests/vscode-webview-view.fixture.ts")).probe(action),
        action,
      );
    const frame = page.frameLocator(".extension-webview-body .webview-iframe:visible");
    const counter = frame.locator("#count");
    const asset = frame.locator("#asset");

    await probe("focus");
    await expect(counter).toHaveText("0");
    await expect.poll(() => asset.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(12);
    await expect.poll(() => probe("state")).toMatchObject({
      resolved: [{ type: "harness.probeWebview", visible: true, context: null, canCancel: true }],
    });

    await page.evaluate(async () => (await import("/tests/vscode-webview-view.fixture.ts")).hideView());
    await expect.poll(() => probe("state")).toMatchObject({ visibility: [false] });
    await probe("show");
    await expect.poll(() => probe("state")).toMatchObject({ visibility: [false, true] });
    await expect(counter).toHaveText("0");
    expect(await probe("post")).toBe(true);
    await expect.poll(() => probe("state")).toMatchObject({ replies: [1] });
    await expect(counter).toHaveText("1");

    await page.evaluate(async () => (await import("/tests/vscode-webview-view.fixture.ts")).closeView());
    await expect.poll(() => probe("state")).toMatchObject({ disposed: 1 });
    expect(await probe("post")).toBe(false);

    const reopening = probe("focus");
    await expect(counter).toHaveText("1");
    await expect.poll(() => probe("state")).toMatchObject({
      resolved: [
        { type: "harness.probeWebview", context: null },
        { type: "harness.probeWebview", context: { count: 1 } },
      ],
    });
    await page.evaluate(async () => (await import("/tests/vscode-webview-view.fixture.ts")).closeView());
    await reopening;
    await expect.poll(() => probe("state")).toMatchObject({ disposed: 2, canceled: 1 });
  } finally {
    await page.evaluate(async (state) => {
      const fixture = await import("/tests/vscode-webview-view.fixture.ts");
      await fixture.cleanup("harness.webview-view-probe", state);
    }, started).catch(() => {});
    rmSync(root, { recursive: true, force: true });
  }
});

test("inactive webview view containers in sidebar history do not resolve or steal focus on startup", async ({
  page,
}) => {
  const artifacts = join(process.cwd(), "temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "vscode-webview-view-inactive-"));
  let started: { workspaceId: string; sessionId: string } | undefined;
  try {
    const extensionsDir = join(root, "extensions");
    const extension = join(extensionsDir, "probe");
    mkdirSync(extension, { recursive: true });
    writeFileSync(
      join(extension, "package.json"),
      JSON.stringify({
        publisher: "harness",
        name: "webview-view-inactive-probe",
        version: "1.0.0",
        main: "extension.cjs",
        activationEvents: ["onStartupFinished"],
        contributes: {
          views: { explorer: [{ id: "harness.inactiveProbeWebview", name: "Inactive Probe", type: "webview" }] },
        },
      }),
    );
    writeFileSync(
      join(extension, "extension.cjs"),
      `
        const vscode = require("vscode");
        exports.activate = context => {
          const viewId = "harness.inactiveProbeWebview";
          let resolved = 0;
          context.subscriptions.push(vscode.window.registerWebviewViewProvider(viewId, {
            async resolveWebviewView(view) {
              resolved++;
              view.webview.html = "<p>resolved</p>";
              await vscode.commands.executeCommand(viewId + ".focus");
            },
          }));
          context.subscriptions.push(vscode.commands.registerCommand("harness.webviewView.inactiveProbe", action => {
            if (action === "resolved") return resolved;
          }));
        };
      `,
    );

    await page.goto("/");
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
    started = await page.evaluate(
      async ({ root, extensionsDir }) => {
        const fixture = await import("/tests/vscode-webview-view.fixture.ts");
        return fixture.start(root, extensionsDir);
      },
      { root, extensionsDir },
    );
    await expect
      .poll(
        () =>
          page.evaluate(async () =>
            (await import("/tests/vscode-webview-view.fixture.ts")).ready("harness.webviewView.inactiveProbe"),
          ),
        { timeout: 15_000 },
      )
      .toBe(true);

    // Visit the extension view container once so it enters sidebar history, then switch away.
    await page.evaluate(async () => {
      const fixture = await import("/tests/vscode-webview-view.fixture.ts");
      fixture.openSecondaryPanel("ext-view-container:explorer");
    });
    await expect
      .poll(() =>
        page.evaluate(async () =>
          (await import("/tests/vscode-webview-view.fixture.ts")).probe("resolved", "harness.webviewView.inactiveProbe"),
        ),
      )
      .toBe(1);
    await page.evaluate(async () => {
      const fixture = await import("/tests/vscode-webview-view.fixture.ts");
      fixture.openSecondaryPanel("prompt-stash");
    });
    await expect(page.getByRole("button", { name: "Prompt Stash" })).toHaveAttribute("aria-expanded", "true");

    // Reloading restores sidebar history with Prompt Stash active and Explorer inactive.
    await page.reload();
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
    await expect
      .poll(
        () =>
          page.evaluate(async () =>
            (await import("/tests/vscode-webview-view.fixture.ts")).ready("harness.webviewView.inactiveProbe"),
          ),
        { timeout: 15_000 },
      )
      .toBe(true);

    // Give any eager registerWebviewViewProvider resolution a chance to settle.
    await page.waitForTimeout(300);
    expect(
      await page.evaluate(async () =>
        (await import("/tests/vscode-webview-view.fixture.ts")).probe("resolved", "harness.webviewView.inactiveProbe"),
      ),
    ).toBe(0);
    await expect(page.getByRole("button", { name: "Prompt Stash" })).toHaveAttribute("aria-expanded", "true");

    await page.evaluate(async () => {
      const fixture = await import("/tests/vscode-webview-view.fixture.ts");
      fixture.openSecondaryPanel("ext-view-container:explorer");
    });
    await expect
      .poll(() =>
        page.evaluate(async () =>
          (await import("/tests/vscode-webview-view.fixture.ts")).probe("resolved", "harness.webviewView.inactiveProbe"),
        ),
      )
      .toBe(1);
    expect(
      await page.evaluate(async () => (await import("/tests/vscode-webview-view.fixture.ts")).activeSecondaryPanel()),
    ).toBe("ext-view-container:explorer");
  } finally {
    await page.evaluate(async (state) => {
      const fixture = await import("/tests/vscode-webview-view.fixture.ts");
      await fixture.cleanup("harness.webview-view-inactive-probe", state);
    }, started).catch(() => {});
    rmSync(root, { recursive: true, force: true });
  }
});
