import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("retains an opted-in webview's running script while switching editor tabs", async ({
  page,
}) => {
  const artifacts = join(process.cwd(), "temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "vscode-webview-context-"));
  try {
    const extensionsDir = join(root, "extensions");
    const extension = join(extensionsDir, "probe");
    mkdirSync(extension, { recursive: true });
    writeFileSync(
      join(extension, "package.json"),
      JSON.stringify({
        publisher: "harness",
        name: "webview-context-probe",
        version: "1.0.0",
        main: "extension.cjs",
        activationEvents: ["onStartupFinished"],
      }),
    );
    const html = `
      <style>
        body { margin: 0; padding: 44px; }
        main { max-width: 620px; }
        h1 { font-size: 26px; font-weight: 500; margin: 0 0 12px; }
        p { color: var(--vscode-descriptionForeground); line-height: 1.6; }
        output { display: block; font-size: 64px; margin: 24px 0; }
      </style>
      <main>
        <h1>Webview context</h1>
        <p>Messages handled by this running script</p>
        <output id="count">0</output>
        <p>One message arrived before switching tabs. Another arrived while this tab was hidden.</p>
      </main>
      <script>
        const vscode = acquireVsCodeApi();
        let count = 0;
        addEventListener("message", () => {
          document.getElementById("count").textContent = ++count;
          vscode.postMessage(count);
        });
      </script>`;
    writeFileSync(
      join(extension, "extension.cjs"),
      `
        const vscode = require("vscode");
        exports.activate = context => {
          const panels = new Map();
          context.subscriptions.push(vscode.commands.registerCommand(
            "harness.webviewContext.probe",
            (action, title) => {
              if (action === "retain" || action === "open") {
                const panel = vscode.window.createWebviewPanel(
                  "context-probe",
                  title,
                  vscode.ViewColumn.Active,
                  {
                    enableScripts: true,
                    ...(action === "retain" ? { retainContextWhenHidden: true } : {}),
                  },
                );
                const replies = [];
                panel.webview.onDidReceiveMessage(count => replies.push(count));
                panel.webview.html = ${JSON.stringify(html)};
                panels.set(title, { panel, replies });
                context.subscriptions.push(panel);
                return;
              }
              const { panel, replies } = panels.get(title);
              if (action === "increment") return panel.webview.postMessage("increment");
              if (action === "replies") return [...replies];
              if (action === "close") panel.dispose();
            },
          ));
        };
      `,
    );

    await page.goto("/");
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
    await page.evaluate(
      async ({ root, extensionsDir }) => {
        const fixture = await import("/tests/vscode-webview-context.fixture.ts");
        await fixture.start(root, extensionsDir);
      },
      { root, extensionsDir },
    );
    await expect
      .poll(() =>
        page.evaluate(async () => (await import("/tests/vscode-webview-context.fixture.ts")).ready()),
      )
      .toBe(true);

    const probe = (action: string, title: string) =>
      page.evaluate(
        async ({ action, title }) => {
          const fixture = await import("/tests/vscode-webview-context.fixture.ts");
          return await fixture.probe(action, title);
        },
        { action, title },
      );
    const retained = "Retained context probe";
    const normal = "Default context probe";
    const frames = page.locator(".webview-iframe");
    const counter = page.frameLocator(".webview-iframe:visible").locator("#count");
    const tab = (title: string) => page.locator(".dv-tab").getByText(title, { exact: true });

    await probe("retain", retained);
    await expect(counter).toHaveText("0");
    expect(await probe("increment", retained)).toBe(true);
    await expect.poll(() => probe("replies", retained)).toEqual([1]);

    await probe("open", normal);
    await expect(counter).toHaveText("0");
    await expect(frames).toHaveCount(2);
    expect(await probe("increment", retained)).toBe(true);
    await expect.poll(() => probe("replies", retained)).toEqual([1, 2]);
    expect(await probe("increment", normal)).toBe(true);
    await expect(counter).toHaveText("1");

    await tab(retained).click();
    await expect(frames).toHaveCount(1);
    await expect(counter).toHaveText("2");
    if (process.env.HARNESS_UX_CAPTURE_DIR) {
      mkdirSync(process.env.HARNESS_UX_CAPTURE_DIR, { recursive: true });
      await page.screenshot({
        path: join(process.env.HARNESS_UX_CAPTURE_DIR, `${process.env.HARNESS_UX_PHASE ?? "after"}-webview-context.png`),
        animations: "disabled",
      });
    }
    await tab(normal).click();
    await expect(counter).toHaveText("0");

    await probe("close", retained);
    await expect(tab(retained)).toHaveCount(0);
    await expect(frames).toHaveCount(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
