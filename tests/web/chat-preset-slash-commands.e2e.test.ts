import { expect, it } from "vite-plus/test";
import { brand } from "@harness/brand";
import * as web from "../../apps/web/src/server/scope.ts";
import * as chat from "../../packages/chat-control/src/index.ts";
import * as context from "../../packages/context/src/index.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import * as skills from "../../packages/skills/src/index.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("updates preset skill roots on draft preset switches before the first turn", async () => {
  stubServerEnv({ HARNESS_MOCK_LLM: "0" });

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
