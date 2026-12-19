import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { brand } from "@harness/brand";
import { createDescriptor, Scope } from "@harness/di";
import { LinkedTree } from "@harness/linked-tree";
import {
  ImageModality,
  LlmModelInfo,
  MaxTokensField,
  ModelContextWindowField,
  ModelIdField,
  ModelInputModalitiesField,
  ModelMaxTokensField,
  ModelOutputModalitiesField,
  TextModality,
  type ModelId,
  type ModelProviderId,
} from "@harness/model";
import { ModelProvider, ModelProviderManager } from "@harness/model-provider";
import { ReasoningCapabilityField, ReasoningField } from "@harness/model-selection";
import { McpService } from "@harness/mcp";
import { SqliteService } from "@harness/sqlite";
import { expect, it } from "vite-plus/test";
import { ScriptedMockLlmProvider } from "../../../packages/mock-llm/src/index.ts";
import { PiRuntimeApiKey } from "../src/model-providers.ts";
import { createSession, availableThinkingLevels, type CliSession } from "../src/session.ts";
import { createSessionCatalog, initializeSessionCatalog } from "../src/session-catalog.ts";

it("keeps unsupported thinking capabilities out of Pi and streams through the Harness native bridge", { timeout: 30_000 }, async () => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const temp = mkdtempSync(join(artifacts, "pi-native-metadata-"));
  const agentDir = join(temp, "agent");
  mkdirSync(agentDir);
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
    retry: { enabled: false },
    compaction: { enabled: false },
  }));

  const complete = LlmModelInfo.create({
    provider: brand<ModelProviderId>("deepseek"),
    id: brand<ModelId>("native-fixture"),
    name: "Native fixture",
  })
    .set(ModelInputModalitiesField, [TextModality.create()])
    .set(ModelOutputModalitiesField, [TextModality.create()])
    .set(ModelContextWindowField, 128_000)
    .set(ModelMaxTokensField, 1_024)
    .set(ReasoningCapabilityField, {
      supported: ["high"],
      default: "high",
    });
  const offOnly = new LlmModelInfo(complete)
    .set(ModelIdField, brand<ModelId>("off-only"))
    .set(ReasoningCapabilityField, { supported: false, default: false });
  const unsupported: LlmModelInfo[] = [
    new LlmModelInfo(complete)
      .set(ModelIdField, brand<ModelId>("unsupported-thinking"))
      .set(ReasoningCapabilityField, {
        supported: ["custom-effort"],
        default: "custom-effort",
      }),
    new LlmModelInfo(complete)
      .set(ModelIdField, brand<ModelId>("boolean-toggle"))
      .set(ReasoningCapabilityField, {
        supported: true,
        default: true,
      }),
  ];
  const root = Scope.createRoot();
  root.provideAll([
    createDescriptor(SqliteService, { path: ":memory:" }),
    LinkedTree,
    ModelProviderManager,
    McpService,
    createDescriptor(PiRuntimeApiKey, "fixture-only"),
  ]);
  const sqlite = root.get(SqliteService);
  await initializeSessionCatalog(sqlite, ":memory:");
  await root.ready();
  const catalog = createSessionCatalog(root, ":memory:");
  const provider = root.get(ModelProviderManager).createProviderScope("deepseek");
  provider.provide(createDescriptor(ScriptedMockLlmProvider, {
    models: [...unsupported, complete, offOnly],
  }));
  const mock = provider.get(ModelProvider) as ScriptedMockLlmProvider;
  let session: CliSession | undefined;
  try {
    session = await createSession(root, catalog, {
      cwd: temp,
      database: ":memory:",
      provider: "deepseek",
      model: complete.id,
      thinking: "high",
      extensions: {
        agentDir,
        mode: "rpc",
        paths: [],
        disabled: true,
        noMcp: true,
        noSkills: true,
        noContextFiles: true,
      },
    }, () => undefined);

    expect(session.models.filter((model) => model.provider === "deepseek").map(({ id }) => id))
      .toEqual([complete.id, offOnly.id]);
    const native = session.toPiModel(session.model);
    expect(native).toMatchObject({ api: "harness-native", baseUrl: "", input: ["text"] });
    expect(
      session.toPiModel(
        new LlmModelInfo(complete).set(ModelInputModalitiesField, [ImageModality.create()]),
      ).input,
    )
      .toEqual(["image"]);
    expect(getSupportedThinkingLevels(session.toPiModel(offOnly)))
      .toEqual(["off"]);
    expect(getSupportedThinkingLevels(native)).toEqual(["high"]);
    expect(availableThinkingLevels(session.model)).toEqual(["high"]);
    expect(() => session!.setThinking("off")).toThrow("Thinking level off is not supported");

    for (const model of unsupported) {
      expect(() => session!.toPiModel(model)).toThrow("Model thinking options cannot be represented in Pi");
      expect(() => session!.setModel(model.provider, model.id)).toThrow("Model not found");
    }

    mock.enqueue({ text: "BRIDGE-REPLY" });
    const response = await session.extensions.modelRuntime.completeSimple(native, {
      messages: [{ role: "user", content: "Bridge request", timestamp: Date.now() }],
    }, { reasoning: "high" });
    expect(response).toMatchObject({
      api: "harness-native",
      content: [{ type: "text", text: "BRIDGE-REPLY" }],
      stopReason: "stop",
    });
    expect(mock.requests[0]?.request.options?.get(ReasoningField)).toBe("high");

    const rejected = await session.extensions.modelRuntime.completeSimple(native, {
      messages: [{ role: "user", content: "Default request", timestamp: Date.now() }],
    });
    expect(rejected).toMatchObject({
      stopReason: "error",
      errorMessage: "Thinking level off is not supported by deepseek/native-fixture",
    });
    expect(mock.requests).toHaveLength(1);

    mock.enqueue({ text: "OFF-REPLY" });
    const offResponse = await session.extensions.modelRuntime.completeSimple(session.toPiModel(offOnly), {
      messages: [{ role: "user", content: "Off request", timestamp: Date.now() }],
    });
    expect(offResponse.stopReason).toBe("stop");
    expect(mock.requests[1]?.request.options?.get(ReasoningField)).toBe(false);

    mock.enqueue({ text: "SESSION-REPLY" });
    expect(await session.prompt("Session request")).toBe("SESSION-REPLY");
    expect(session.model.id).toBe(complete.id);

    writeFileSync(join(agentDir, "models.json"), JSON.stringify({
      providers: { deepseek: { modelOverrides: {
        [complete.id]: { contextWindow: 64_000, maxTokens: 512 },
      } } },
    }));
    await session.reload();
    expect(session.toPiModel(session.model)).toMatchObject({ contextWindow: 64_000, maxTokens: 512 });
    mock.enqueue({ text: "CONFIGURED-NATIVE-REPLY" });
    expect(await session.prompt("Configured native request")).toBe("CONFIGURED-NATIVE-REPLY");
    expect(mock.requests.at(-1)?.request.options?.get(MaxTokensField)).toBe(512);
  } finally {
    await session?.dispose();
    root.dispose();
    await sqlite.close();
    rmSync(temp, { recursive: true, force: true });
  }
});
