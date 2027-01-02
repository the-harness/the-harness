import * as presetMod from "../../packages/agent-preset/src/index.ts";
import type { Scope } from "../../packages/di/src/index.ts";
import * as modelTypes from "../../packages/model-selection/src/types.ts";
import * as digestMod from "../../packages/session-digest/src/index.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";

export interface CreatePresetSessionOptions {
  readonly modelId?: string;
  readonly workspaceId?: string;
}

// create({ presetId }) is not part of CreateSessionInput; lock the preset into the digest while
// the session is still a draft so the preset setup runs on undraft.
export async function createPresetSession(
  root: Scope,
  id: SessionId | string,
  presetId: string,
  options: CreatePresetSessionOptions = {},
): Promise<Scope> {
  const sessionId = id as SessionId;
  const manager = root.get(sessions.SessionManager);
  await manager.create({
    id: sessionId,
    ...(options.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
    draft: true,
  });
  const sessionScope = manager.sessions.get(sessionId)!.scope;
  const digest = sessionScope.get(digestMod.SessionDigestService);
  digest.set(
    presetMod.sessionPresetField,
    root.get(presetMod.AgentPresetRegistry).presets.get(presetId as never)!,
  );
  digest.set(modelTypes.sessionModelIdField, (options.modelId ?? "mock") as never);
  manager.undraft(sessionId);
  await sessionScope.ready();
  return sessionScope;
}
