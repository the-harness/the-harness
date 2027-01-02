import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { brand } from "@harness/brand";
import { expect, it } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as digests from "../../packages/session-digest/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import * as statusNode from "../../packages/session-status/src/index.ts";
import * as status from "../../packages/session-status/src/types.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("recovers saved status only when starting the Web runtime", async () => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const directory = mkdtempSync(join(artifacts, "session-status-recovery-"));
  stubServerEnv({ HARNESS_DATA_DIR: directory });
  try {
    const sessionId = brand<SessionId>("recover-status");
    const writer = web.createServerScope();
    const writerDb = writer.get(sqlite.SqliteService);
    try {
      const store = writer.get(digests.SessionDigestStore);
      const digest = store.get(sessionId);
      const running = status.RunningSessionStatus.create({ step: "Thinking" });
      digest.set(status.sessionStatusField, running);
      await store.flush();

      const original = writer.get(statusNode.SessionStatusHostService);
      expect(original.active.items.get(sessionId)).toBe(running);
      class ReplacementStatusHost extends statusNode.SessionStatusHostService {}
      writer.provide(statusNode.SessionStatusHostService, ReplacementStatusHost);
      const replacement = writer.get(statusNode.SessionStatusHostService);
      expect(replacement).not.toBe(original);
      expect(replacement.active.items.get(sessionId)).toBe(running);
      expect(digest.get(status.sessionStatusField)).toBe(running);
    } finally {
      writer.dispose();
      await writerDb.close();
    }

    const reader = web.createServerScope();
    const readerDb = reader.get(sqlite.SqliteService);
    try {
      const restored = reader.get(statusNode.SessionStatusHostService).active.items.get(sessionId);
      expect(restored).toBeInstanceOf(status.FailedSessionStatus);
      expect(restored).toMatchObject({ message: "Interrupted" });
    } finally {
      reader.dispose();
      await readerDb.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
