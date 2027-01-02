import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { createBuiltinLanguageHost } from "../helpers/builtin-languages.ts";
import { createTempDir } from "../helpers/test-lifecycle.ts";

it("extension models accept retry context containing an internal run-stop record", async () => {
  const root = createTempDir("model-retry-");
  const extensions = join(root, "extensions");
  const probe = join(extensions, "probe");
  mkdirSync(probe, { recursive: true });
  writeFileSync(
    join(probe, "package.json"),
    JSON.stringify({
      publisher: "harness",
      name: "model-retry-probe",
      version: "1.0.0",
      main: "extension.cjs",
      activationEvents: ["onCommand:probe.register"],
    }),
  );
  writeFileSync(
    join(probe, "extension.cjs"),
    `
const v = require('vscode');
exports.activate = context => context.subscriptions.push(v.commands.registerCommand('probe.register', async () => {
  context.subscriptions.push(v.lm.registerLanguageModelChatProvider('retry-fixture', {
    provideLanguageModelChatInformation: () => [{ id:'retry-model',name:'Retry fixture',family:'local',version:'1',maxInputTokens:4096,maxOutputTokens:128,capabilities:{} }],
    provideTokenCount: () => 1,
    provideLanguageModelChatResponse(_model,messages,_options,progress) {
      if(messages.length !== 1 || messages[0].role !== v.LanguageModelChatMessageRole.User) throw Error('Unexpected provider context');
      progress.report(new v.LanguageModelTextPart(messages[0].content.map(p=>p.value).join('')));
    }
  }));
  await v.lm.selectChatModels({vendor:'retry-fixture'});
}));
`,
  );
  const fixture = await createBuiltinLanguageHost(root);
  const [llm, manager, bridge, loop, modelProvider, modelApi] = await Promise.all([
    fixture.modules.load<typeof import("../../packages/llm/src/index.ts")>(
      "/packages/llm/src/index.ts",
    ),
    fixture.modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
      "/packages/model-provider/src/index.ts",
    ),
    fixture.modules.load<
      typeof import("../../packages/vscode-ext-host/src/main-thread/language-models.ts")
    >("/packages/vscode-ext-host/src/main-thread/language-models.ts"),
    fixture.modules.load<typeof import("../../packages/agent-loop/src/index.ts")>(
      "/packages/agent-loop/src/index.ts",
    ),
    fixture.modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
      "/packages/model-provider/src/index.ts",
    ),
    fixture.modules.load<typeof import("../../packages/model/src/index.ts")>(
      "/packages/model/src/index.ts",
    ),
  ]);
  fixture.scope.provideAll([manager.ModelProviderManager, modelProvider.ModelProviderManager]);
  const service = fixture.scope.get(modelProvider.ModelProviderManager);
  const models = fixture.scope.run(() =>
    bridge.createMainThreadLanguageModels(
      service,
      fixture.scope.get(manager.ModelProviderManager),
      fixture.host,
    ),
  );
  const stop = fixture.host.registerMainThreadRouter((session, method, args) =>
    models.handle(session, method, args),
  );
  try {
    await fixture.host.scanExtensions(extensions);
    await fixture.host.startSession("retry", [root]);
    await fixture.host.executeCommand("retry", "probe.register");
    const model = service.models.find((m) => m.id.endsWith("/retry-model"))!;
    const response = service.getModelScope(model.id)!.get(modelApi.ModelService).stream({
      messages: [
        loop.RunErrorMessage.create({
          error: llm.UnknownErrorInfo.create({ message: "Local failure before retry" }),
        }),
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "resumed" })] }),
      ],
      usageSource: modelApi.UnknownModelUsageSource.create({}),
    });
    let text = "";
    for await (const chunk of response) if (chunk instanceof llm.TextDeltaChunk) text += chunk.delta;
    expect(text).toBe("resumed");
    expect(fixture.errors).toEqual([]);
  } finally {
    await fixture.host.stopSession("retry");
    await models.dispose();
    stop();
    await fixture.dispose("retry");
  }
});
