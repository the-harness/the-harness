import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("updates preset skill roots on draft preset switches before the first turn", async () => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_CHAT_DB", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("HARNESS_MOCK_LLM", "0");
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  const [web, chat, context, catalog, sessions, skills] = await Promise.all([
    modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
      "/apps/web/src/server/scope.ts",
    ),
    modules.load<typeof import("../../packages/chat-session/src/index.ts")>(
      "/packages/chat-session/src/index.ts",
    ),
    modules.load<typeof import("../../packages/context/src/index.ts")>(
      "/packages/context/src/index.ts",
    ),
    modules.load<typeof import("../../packages/session-catalog/src/index.ts")>(
      "/packages/session-catalog/src/index.ts",
    ),
    modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
      "/packages/session-manager/src/index.ts",
    ),
    modules.load<typeof import("../../packages/skills/src/index.ts")>(
      "/packages/skills/src/index.ts",
    ),
  ]);

  const root = web.createServerScope();
  const sessionId = "draft-preset-skill-roots";
  root.get(catalog.SessionCatalog).create({ id: sessionId, workspaceId: "fixture", draft: true });
  const sessionScope = root.get(sessions.SessionManager).get(sessionId)!;
  const session = sessionScope.get(chat.ChatSession);
  const skillsService = sessionScope.get(skills.SkillsService);
  const hasKimiSkillRoot = () =>
    skillsService.roots().some((entry) => entry.directory.endsWith("/.kimi-code/skills"));

  try {
    expect(sessionScope.getOptional(context.Context)).toBeUndefined();
    expect(hasKimiSkillRoot()).toBe(false);

    session.configure({ presetId: "kimi-coding-agent" });
    expect(sessionScope.getOptional(context.Context)).toBeUndefined();
    await expect.poll(hasKimiSkillRoot).toBe(true);

    session.configure({ presetId: "pi-coding-agent" });
    expect(sessionScope.getOptional(context.Context)).toBeUndefined();
    await expect.poll(hasKimiSkillRoot).toBe(false);

    session.configure({ presetId: "kimi-coding-agent" });
    await expect.poll(hasKimiSkillRoot).toBe(true);
  } finally {
    root.dispose();
  }
});
