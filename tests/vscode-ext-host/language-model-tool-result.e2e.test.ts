import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { createBuiltinLanguageHost } from "../helpers/builtin-languages.ts";
import { createTempDir } from "../helpers/test-lifecycle.ts";

it("extension workers expose the proposed language model tool result subclass", async () => {
  const root = createTempDir("tool-result-");
  const extensions = join(root, "extensions");
  const probe = join(extensions, "probe");
  mkdirSync(probe, { recursive: true });
  writeFileSync(join(probe, "package.json"), JSON.stringify({ publisher: "harness", name: "tool-result-probe", version: "1.0.0", main: "extension.cjs", activationEvents: ["onCommand:probe.result"] }));
  writeFileSync(join(probe, "extension.cjs"), `
const v = require('vscode');
exports.activate = context => context.subscriptions.push(v.commands.registerCommand('probe.result', () => {
  const part = new v.LanguageModelToolResultPart2('call', [new v.LanguageModelTextPart('ok')], true);
  const text = new v.LanguageModelTextPart2('visible', [v.LanguageModelPartAudience.User]);
  const data = new v.LanguageModelDataPart2(Uint8Array.of(65), 'text/plain', [v.LanguageModelPartAudience.Assistant]);
  return { textPart: { base: text instanceof v.LanguageModelTextPart, current: text instanceof v.LanguageModelTextPart2, value: text.value, audience: text.audience }, dataPart: { base: data instanceof v.LanguageModelDataPart, current: data instanceof v.LanguageModelDataPart2, bytes: [...data.data], mimeType: data.mimeType, audience: data.audience }, base: part instanceof v.LanguageModelToolResultPart, current: part instanceof v.LanguageModelToolResultPart2, callId: part.callId, text: part.content[0].value, isError: part.isError };
}));
`);
  const fixture = await createBuiltinLanguageHost(root);
  try {
    await fixture.host.scanExtensions(extensions);
    await fixture.host.startSession("probe", [root]);
    expect(await fixture.host.executeCommand("probe", "probe.result")).toEqual({
      textPart: { base: true, current: true, value: "visible", audience: [1] },
      dataPart: { base: true, current: true, bytes: [65], mimeType: "text/plain", audience: [0] },
      base: true, current: true, callId: "call", text: "ok", isError: true,
    });
  } finally {
    await fixture.host.stopSession("probe");
    await fixture.dispose("probe");
  }
});
