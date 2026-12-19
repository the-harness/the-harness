import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it, vi } from "vite-plus/test";
import { Range, Uri } from "../../packages/vscode-types/src/index.ts";
import { createExtensionHostFixture } from "../helpers/extension-host.ts";

const extensionSource = String.raw`
const vscode = require("vscode");
exports.activate = ({ subscriptions }) => {
  const resource = vscode.Uri.parse("fixture-inline:/probe.ts?draft=1#scope");
  const range = new vscode.Range(0, 0, 2, 0);
  const stoppedLocation = new vscode.Range(1, 0, 1, 2);
  let started = false, cancelled = false;
  const provider = {
    provideInlineValues(document, viewport, frame, token) {
      if (this !== provider || document.getText() !== "const foo = 6;\nfoo;\n" ||
          document.uri.toString() !== resource.toString() ||
          !(viewport instanceof vscode.Range) || !viewport.isEqual(range) ||
          !(frame.stoppedLocation instanceof vscode.Range) ||
          !frame.stoppedLocation.isEqual(stoppedLocation) || token.isCancellationRequested) {
        throw new Error("Unexpected inline value arguments");
      }
      if (frame.frameId === 99) {
        started = true;
        return new Promise(resolve => token.onCancellationRequested(() => {
          cancelled = true;
          resolve([new vscode.InlineValueText(stoppedLocation, "cancelled")]);
        }));
      }
      if (frame.frameId !== 7) throw new Error("Unexpected frame ID");
      return [
        new vscode.InlineValueText(stoppedLocation, "foo = 6"),
        new vscode.InlineValueVariableLookup(stoppedLocation),
        new vscode.InlineValueEvaluatableExpression(stoppedLocation, "foo + 1"),
      ];
    },
  };
  const exact = { language: "typescript", scheme: "fixture-inline" };
  const earlier = vscode.languages.registerInlineValuesProvider(exact, {
    provideInlineValues: () => [new vscode.InlineValueText(stoppedLocation, "older match")],
  });
  const registration = vscode.languages.registerInlineValuesProvider(exact, provider);
  subscriptions.push(
    earlier,
    registration,
    vscode.languages.registerInlineValuesProvider("*", {
      provideInlineValues: () => [new vscode.InlineValueText(stoppedLocation, "wildcard")],
    }),
    vscode.languages.registerInlineValuesProvider(exact, { provideInlineValues: () => null }),
    vscode.languages.registerInlineValuesProvider("json", {
      provideInlineValues() { throw new Error("Nonmatching provider was called"); },
    }),
    vscode.workspace.registerTextDocumentContentProvider("fixture-inline", {
      provideTextDocumentContent: () => "const foo = 6;\nfoo;\n",
    }),
    vscode.commands.registerCommand("fixture.inlineValues", async () => {
      const values = await vscode.commands.executeCommand(
        "vscode.executeInlineValueProvider", resource, range, { frameId: 7, stoppedLocation },
      );
      return {
        typedRanges: values.every(value => value.range instanceof vscode.Range),
        values: values.map(value => value.text ?? value.expression ?? value.caseSensitiveLookup),
      };
    }),
    vscode.commands.registerCommand("fixture.disposeInlineValues", () => registration.dispose()),
    vscode.commands.registerCommand("fixture.inlineValueStatus", () => ({ started, cancelled })),
  );
};
`;

it("queries matching inline value providers with the stopped frame in a real extension worker", async () => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "inline-value-provider-"));
  const extensions = join(root, "extensions");
  const directory = join(extensions, "fixture");
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({
      publisher: "regression",
      name: "inline-values",
      version: "1.0.0",
      main: "index.cjs",
      activationEvents: ["onCommand:fixture.inlineValues"],
    }),
  );
  writeFileSync(join(directory, "index.cjs"), extensionSource);
  const { service, dispose } = await createExtensionHostFixture();
  const session = "inline-value-provider";
  const off = service.onMainThreadCall(async (_session, method, _args, requestId) => {
    service.resolveMainCall(
      requestId,
      method === "workspace.resolveDocumentLanguage" ? "typescript" : undefined,
    );
  });
  try {
    await service.scanExtensions(extensions);
    await service.startSession(session, [root], { storageRoot: join(root, "host-storage") });
    const query = () => service.executeCommand(session, "fixture.inlineValues");
    assert.deepEqual(await query(), {
      typedRanges: true,
      values: ["foo = 6", true, "foo + 1", "older match", "wildcard"],
    });

    const uri = Uri.parse("fixture-inline:/probe.ts?draft=1#scope");
    const range = new Range(0, 0, 2, 0);
    const stoppedLocation = new Range(1, 0, 1, 2);
    await assert.rejects(
      service.executeCommand(session, "vscode.executeInlineValueProvider", uri, range, { frameId: 7 }),
      /inline value context/,
    );
    const cancellation = new AbortController();
    const cancelledQuery = assert.rejects(
      service.executeCommandWithSignal(
        session,
        "vscode.executeInlineValueProvider",
        [uri, range, { frameId: 99, stoppedLocation }],
        cancellation.signal,
      ),
      /cancel/i,
    );
    const status = () => service.executeCommand(session, "fixture.inlineValueStatus");
    try {
      await vi.waitFor(async () => assert.deepEqual(await status(), { started: true, cancelled: false }));
    } finally {
      cancellation.abort(new Error("Inline value query canceled"));
    }
    await cancelledQuery;
    await vi.waitFor(async () => assert.deepEqual(await status(), { started: true, cancelled: true }));

    await service.executeCommand(session, "fixture.disposeInlineValues");
    assert.deepEqual(await query(), { typedRanges: true, values: ["older match", "wildcard"] });
  } finally {
    off();
    await dispose(session);
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
