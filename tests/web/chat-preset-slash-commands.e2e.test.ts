import { expect, it, vi } from "vite-plus/test";
import { brand } from "@harness/brand";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("updates preset skill roots on draft preset switches before the first turn", async () => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("HARNESS_MOCK_LLM", "0");
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  const [web, chat, context, sessions, skills] = await Promise.all([
    modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
      "/apps/web/src/server/scope.ts",
    ),
    modules.load<typeof import("../../packages/chat-control/src/index.ts")>(
      "/packages/chat-control/src/index.ts",
    ),
    modules.load<typeof import("../../packages/context/src/index.ts")>(
      "/packages/context/src/index.ts",
    ),
    modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
      "/packages/session-manager/src/index.ts",
    ),
    modules.load<typeof import("../../packages/skills/src/index.ts")>(
      "/packages/skills/src/index.ts",
    ),
  ]);

  const root = web.createServerScope();
  const sessionId = brand<SessionId>("draft-preset-skill-roots");
  await root.get(sessions.SessionManager).create({ id: sessionId, workspaceId: "fixture", draft: true });
  const sessionScope = root.get(sessions.SessionManager).sessions.get(sessionId)?.scope!;
  const session = sessionScope.get(chat.ChatControlService);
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
