import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "./fixtures.ts";
import { Uri, type TextDocumentSnapshot } from "../../packages/vscode-types/src/index.ts";
import { createExtensionHostFixture } from "../helpers/extension-host.ts";

test("the first provider queries see bundled languages on unopened resources", async ({ page }) => {
  const artifacts = resolve("temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "vscode-provider-readiness-"));
  const extensions = join(root, "extensions");
  const extension = join(extensions, "probe");
  await mkdir(extension, { recursive: true });
  await writeFile(
    join(extension, "package.json"),
    JSON.stringify({
      publisher: "test",
      name: "provider-readiness",
      version: "1.0.0",
      main: "./index.cjs",
      activationEvents: ["onStartupFinished"],
    }),
  );
  await writeFile(
    join(extension, "index.cjs"),
    `
const vscode = require("vscode");
exports.activate = ({ subscriptions }) => {
  subscriptions.push(vscode.commands.registerCommand("probe.hover", async (resource) => {
    const uri = vscode.Uri.from(resource);
    const query = () => vscode.commands.executeCommand(
      "vscode.executeHoverProvider", uri, new vscode.Position(1, 1),
    );
    const results = await Promise.all([query(), query()]);
    return results.map(hovers => hovers.flatMap(hover => hover.contents.map(content => content.value)));
  }));
  subscriptions.push(vscode.commands.registerCommand("probe.symbols", async (resource) => {
    const symbols = await vscode.commands.executeCommand(
      "vscode.executeDocumentSymbolProvider", vscode.Uri.from(resource),
    );
    return symbols?.map(symbol => symbol.name) ?? [];
  }));
};
`,
  );

  function snapshot(name: string, languageId: string, text: string): TextDocumentSnapshot {
    return {
      uri: Uri.file(join(root, name)).toJSON(),
      text,
      languageId,
      version: 1,
      isDirty: false,
      eol: 1,
    };
  }
  const model = snapshot("initial.txt", "plaintext", "");
  const typescript = snapshot("query.ts", "typescript", "const answer = 42;\nanswer;\n");
  const javascript = snapshot("query.js", "javascript", "const answer = 42;\nanswer;\n");
  const json = snapshot("query.json", "json", '{"answer": 42}');
  const unopened = [typescript, javascript, json];
  const host = await createExtensionHostFixture();
  const session = "provider-readiness";
  const unlisten = host.service.onMainThreadCall(async (id, method, args, requestId) => {
    try {
      const result =
        method === "workspace.openTextDocument" || method.startsWith("languages.")
          ? await page.evaluate(
              async ({ id, method, args }) =>
                (await import("/tests/vscode-provider-commands.fixture.ts")).dispatchProviderCommand(
                  id,
                  method,
                  args,
                ),
              { id, method, args },
            )
          : undefined;
      host.service.resolveMainCall(requestId, result);
    } catch (error) {
      host.service.resolveMainCall(requestId, undefined, error as Error);
    }
  });

  try {
    await page.goto("/tests/vscode-empty.fixture.html");
    await page.evaluate(async ({ model, unopened }) => {
      const { openProviderCommandModel } =
        await import("/tests/vscode-provider-commands.fixture.ts");
      openProviderCommandModel(
        model,
        () => {
          throw new Error("No extension provider should be called");
        },
        unopened,
      );
    }, { model, unopened });
    await host.service.scanExtensions(extensions);
    await host.service.startSession(session, [root], {
      documents: [model],
      storageRoot: join(root, "storage"),
    });
    await host.service.activateByEvent(session, "onStartupFinished");

    for (const document of [typescript, javascript]) {
      const results = await host.service.executeCommand<string[][]>(
        session,
        "probe.hover",
        document.uri,
      );
      expect(results).toHaveLength(2);
      for (const hover of results) expect(hover.join("\n")).toContain("const answer");
    }
    expect(await host.service.executeCommand(session, "probe.symbols", json.uri)).toContain(
      "answer",
    );

    const retained = await page.evaluate(async (uris) => {
      const { hasResourceQueryModel } = await import("/tests/vscode-provider-commands.fixture.ts");
      return uris.some(hasResourceQueryModel);
    }, unopened.map(({ uri }) => uri));
    expect(retained).toBe(false);
  } finally {
    unlisten();
    await page.evaluate(async () => {
      (await import("/tests/vscode-provider-commands.fixture.ts")).closeProviderCommandModel();
    }).catch(() => undefined);
    await host.dispose(session);
    await rm(root, { recursive: true, force: true });
  }
});
