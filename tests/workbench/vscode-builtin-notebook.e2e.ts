import { createHash } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";
import { captureBrowserErrors } from "../helpers/browser-errors.ts";

const builtins =
  process.env.HARNESS_VSCODE_BUILTINS_DIR ??
  "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";

test("Notebook preview renders official saved outputs, Markdown and attachments and releases them on close", async ({ page }) => {
  test.skip(
    !existsSync(join(builtins, "ipynb/package.json")) ||
      !existsSync(join(builtins, "notebook-renderers/package.json")) ||
      !existsSync(join(builtins, "markdown-language-features/package.json")),
    "Official notebook extensions are not installed",
  );
  test.setTimeout(90_000);
  const artifacts = join(process.cwd(), "temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "builtin-notebook-"));
  try {
    const extensions = join(root, "extensions");
    mkdirSync(extensions);
    for (const name of ["ipynb", "notebook-renderers", "markdown-language-features"])
      cpSync(join(builtins, name), join(extensions, name), { recursive: true });
    const probe = join(extensions, "probe");
    mkdirSync(probe);
    writeFileSync(join(probe, "package.json"), JSON.stringify({
      publisher: "harness", name: "notebook-probe", version: "1.0.0", main: "extension.cjs",
      activationEvents: ["onStartupFinished"],
    }));
    writeFileSync(join(probe, "extension.cjs"), `
      const v = require('vscode');
      exports.activate = context => {
        const closed = [];
        context.subscriptions.push(v.workspace.onDidCloseNotebookDocument(document => closed.push({ uri: document.uri.toString(), isClosed: document.isClosed })));
        context.subscriptions.push(v.commands.registerCommand('harness.notebook.inspect', () => ({
          documents: v.workspace.notebookDocuments.map(document => ({ type: document.notebookType, cells: document.cellCount, isClosed: document.isClosed })), closed
        })));
      };
    `);
    const name = "saved-outputs.ipynb";
    const image = "iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAIAAADmAupWAAAAbUlEQVR4nO3PsQmAUBBEwV+Obdiuib3Yi/kPjbzs4BYGNl14s47rKfbeZ7HE70qMBgYGBo6KBgYG/sAzs/q+wAnRwMDAwFHRwMAFeGZW3xc4IRoYGBg4KhoYuADPzOr7AidEAwMDA0dFAwP/bwNanxmLbfABngAAAABJRU5ErkJggg==";
    writeFileSync(join(root, name), JSON.stringify({
      nbformat: 4, nbformat_minor: 5, metadata: { language_info: { name: "python" } },
      cells: [{
        cell_type: "code", metadata: {}, execution_count: 1, source: ["print('saved notebook')"],
        outputs: [
          { output_type: "execute_result", execution_count: 1, metadata: {}, data: { "text/plain": ["Saved plain output"] } },
          { output_type: "display_data", metadata: {}, data: { "text/html": ["<strong id='rich-output'>Rich saved output</strong>"], "text/plain": ["HTML fallback must not appear"] } },
          { output_type: "display_data", metadata: {}, data: { "image/png": image, "text/plain": ["Image fallback must not appear"] } },
          { output_type: "stream", name: "stdout", text: ["Saved stream output\n"] },
        ],
      }, { cell_type: "markdown", metadata: {}, attachments: { "local.png": { "image/png": image } }, source: ["# Saved markdown cell\n\n**Rich Markdown**\n\n![Local attachment](attachment:local.png)"] }],
    }));
    const getErrors = await captureBrowserErrors(page);
    page.on("console", message => {
      if (message.type() === "error") appendFileSync(join(root, "browser-errors.log"), message.text() + "\n");
    });
    const revoked: string[] = [];
    await page.exposeFunction("recordNotebookRevoke", (url: string) => revoked.push(url));
    await page.addInitScript(() => {
      const revoke = URL.revokeObjectURL;
      URL.revokeObjectURL = function (url) {
        void (window as typeof window & { recordNotebookRevoke(url: string): Promise<void> }).recordNotebookRevoke(url);
        revoke.call(URL, url);
      };
    });
    const rendererResponses: { url: string; sha256: string }[] = [];
    const responseBodies: Promise<void>[] = [];
    page.on("response", response => {
      if (response.url().includes("notebook-renderers/renderer-out/index.js"))
        responseBodies.push(response.body().then(body => {
          rendererResponses.push({ url: response.url(), sha256: createHash("sha256").update(body).digest("hex") });
        }));
    });
    await page.goto("/");
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
    await page.evaluate(async ({ extensions, root, name }) => {
      const fixture = await import("/tests/vscode-builtin-languages.fixture.ts");
      await (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(root, extensions, true);
      await fixture.refreshContributions();
      await fixture.openDocument(root + "/" + name);
    }, { extensions, root, name });
    await expect.poll(() => page.evaluate(async () =>
      (await import("/tests/vscode-notebook.fixture.ts")).ready(),
    )).toBe(true);
    await page.getByRole("button", { name: "Open command palette", exact: true }).click();
    await page.getByRole("combobox", { name: "Search commands", exact: true }).fill(">Preview Saved Notebook Outputs");
    await page.getByRole("option", { name: /Notebook: Preview Saved Notebook Outputs/ }).click();
    const frame = page.frameLocator(".webview-iframe");
    await expect(frame.locator("#status")).toContainText("2 cells · 4 outputs", { timeout: 30_000 });
    await expect(frame.locator(".notebook-cell")).toHaveCount(2);
    await expect(frame.locator(".cell-source").first()).toHaveText("print('saved notebook')");
    await expect(frame.locator(".output-plaintext")).toHaveText("Saved plain output");
    await expect(frame.locator("#rich-output")).toHaveText("Rich saved output");
    await expect(frame.locator(".output-stream")).toContainText("Saved stream output");
    await expect(frame.locator(".output[data-renderer='vscode.builtin-renderer']")).toHaveCount(4);
    await expect.poll(() => frame.locator(".output img").evaluate(image => ({ width: (image as HTMLImageElement).naturalWidth, height: (image as HTMLImageElement).naturalHeight }))).toEqual({ width: 80, height: 40 });
    await expect(frame.getByText("HTML fallback must not appear", { exact: true })).toHaveCount(0);
    await expect(frame.locator(".cell-markdown h1")).toHaveText("Saved markdown cell");
    await expect(frame.locator(".cell-markdown strong")).toHaveText("Rich Markdown");
    await expect.poll(() => frame.locator(".cell-markdown img").evaluate(image => ({ width: (image as HTMLImageElement).naturalWidth, height: (image as HTMLImageElement).naturalHeight }))).toEqual({ width: 80, height: 40 });
    await expect(frame.locator(".cell-markdown img")).toHaveAttribute("src", /^data:image\/png;base64,/);
    const blobUrl = await frame.locator(".output img").getAttribute("src");
    expect(blobUrl).toMatch(/^blob:/);
    const before = await page.evaluate(async () => (await import("/tests/vscode-notebook.fixture.ts")).snapshot());
    expect(before.notebooks).toMatchObject({ documents: [{ type: "jupyter-notebook", cells: 2, isClosed: false }] });
    await Promise.all(responseBodies);
    expect(rendererResponses).toHaveLength(1);
    expect(rendererResponses[0]!.sha256).toBe(createHash("sha256").update(readFileSync(join(builtins, "notebook-renderers/renderer-out/index.js"))).digest("hex"));
    await page.screenshot({ path: join(root, "notebook.png") });
    await page.getByRole("button", { name: `Close ${name} — Outputs`, exact: true }).click();
    await expect(page.locator(".webview-iframe")).toHaveCount(0);
    await expect.poll(async () => (await page.evaluate(async () => (await import("/tests/vscode-notebook.fixture.ts")).snapshot())).notebooks).toMatchObject({ documents: [], closed: [{ isClosed: true }] });
    await expect.poll(() => revoked).toContain(blobUrl);
    const after = await page.evaluate(async () => (await import("/tests/vscode-notebook.fixture.ts")).snapshot());
    expect(after.panels).toEqual([]);
    await page.getByRole("tab", { name, exact: true }).click();
    await page.evaluate(async () => (await import("/tests/vscode-notebook.fixture.ts")).previewConcurrently());
    await expect(page.locator(".webview-iframe")).toHaveCount(1);
    await expect(frame.locator("#status")).toContainText("2 cells · 4 outputs");
    const concurrentBefore = await page.evaluate(async () => (await import("/tests/vscode-notebook.fixture.ts")).snapshot());
    expect(concurrentBefore.panels).toHaveLength(1);
    expect(concurrentBefore.notebooks).toMatchObject({ documents: [{ type: "jupyter-notebook", cells: 2 }] });
    const concurrentBlob = await frame.locator(".output img").getAttribute("src");
    await page.getByRole("button", { name: `Close ${name} — Outputs`, exact: true }).click();
    await expect(page.locator(".webview-iframe")).toHaveCount(0);
    await expect.poll(() => revoked).toContain(concurrentBlob);
    await expect.poll(async () => (await page.evaluate(async () => (await import("/tests/vscode-notebook.fixture.ts")).snapshot())).notebooks).toMatchObject({ documents: [], closed: [{ isClosed: true }, { isClosed: true }] });
    const concurrentAfter = await page.evaluate(async () => (await import("/tests/vscode-notebook.fixture.ts")).snapshot());
    expect(concurrentAfter.panels).toEqual([]);
    const errors = await getErrors();
    writeFileSync(join(root, "report.json"), JSON.stringify({ before, after, concurrentBefore, concurrentAfter, rendererResponses, revoked, errors }, null, 2));
    expect(errors).toEqual([]);
    console.info(`Notebook renderer evidence: ${root}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
