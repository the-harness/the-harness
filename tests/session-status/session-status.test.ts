import { describe, expect, it } from "vite-plus/test";
import * as sessionStatus from "../../packages/session-status/src/types.ts";
describe("session status variants", () => {
  it("presents a running status and recovers it as failed after a restart", async () => {

    const running = sessionStatus.RunningSessionStatus.create({ step: "thinking" });
    expect(running.present()).toMatchObject({
      icon: "i-codicon-chat-sparkle",
      color: "var(--accent)",
      pulse: true,
      description: "thinking",
      tooltip: "thinking",
    });
    const recovered = running.recover();
    expect(recovered).toBeInstanceOf(sessionStatus.FailedSessionStatus);
    expect(recovered!.present()).toMatchObject({ description: "Failed", tooltip: "Interrupted" });
  });

  it("clears acknowledged terminal statuses but keeps blocked status recoverable", async () => {

    expect(sessionStatus.CompletedSessionStatus.create().acknowledge()).toBeUndefined();
    expect(
      sessionStatus.FailedSessionStatus.create({ message: "boom" }).acknowledge(),
    ).toBeUndefined();
    const blocked = sessionStatus.WaitingForUserSessionStatus.create({ reason: "needs input" });
    expect(blocked.present()).toMatchObject({ description: "needs input" });
    expect(blocked.acknowledge()).toBeUndefined();
    expect(blocked.recover()).toBe(blocked);
  });
});
