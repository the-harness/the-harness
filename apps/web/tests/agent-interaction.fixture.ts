import { brand } from "@harness/brand";
import type { SessionId } from "@harness/session-manager/types";
import { computed, createApp, effectScope, h, ref } from "vue";
import { scopeKey } from "@harness/ui-di";
import { NotificationCenter, UiNotificationService } from "@harness/ui-notifications";
import { AskUserCard, UserInputInteraction, type InteractionResult, type UserInputResponse } from "@harness/user-interaction/ui";
import KimiGoalComposerSlot from "../../../packages/kimi-goal/src/ui/components/KimiGoalComposerSlot.vue";
import { UiKimiGoalService } from "../../../packages/kimi-goal/src/ui/service.ts";
import type { GoalSnapshot } from "../../../packages/kimi-goal/src/types.ts";
import "../src/style.css";
import "virtual:uno.css";

const testCase = new URLSearchParams(location.search).get("case");
document.documentElement.dataset.theme = "dark";
const goal = ref<GoalSnapshot | null>({
  goalId: "goal-1",
  objective: "Check the build logs",
  status: "active",
  turnsUsed: 3,
  tokensUsed: 0,
  wallClockMs: 0,
  budget: { remainingTurns: null, remainingTokens: null, remainingWallClockMs: null },
  createdAt: 0,
  updatedAt: 0,
});
const calls = ref(0);
let rejectRequest: (() => void) | undefined;
const goalSession = {
  sessionId: brand<SessionId>("demo"),
  goal: computed(() => goal.value),
  async pauseGoal() {
    calls.value++;
    return new Promise<never>((_, reject) => {
      rejectRequest = () => reject(new Error("Fixture connection interrupted"));
    });
  },
};
const notifications = effectScope().run(() => new UiNotificationService())!;
const request = UserInputInteraction.create({
  questions: [{ id: "answer", question: "Deployment phrase", secret: testCase === "secret" }],
});
const answerLength = ref<number>();

const app = createApp({
  setup: () => () => h("main", { style: { padding: "24px", maxWidth: "440px" } }, [
    testCase?.startsWith("goal")
      ? [
        h("h2", "Goal controls"),
        h(KimiGoalComposerSlot),
        testCase === "goal-failure"
          ? h("button", { onClick: () => rejectRequest?.() }, "Interrupt request")
          : null,
        h("p", `Pause requests: ${calls.value}`),
        h(NotificationCenter),
      ]
      : [
        h(AskUserCard, {
          request,
          resolve: async (result: InteractionResult<UserInputResponse>) => {
            if (result.status === "resolved") {
              answerLength.value = result.data.answers[0]?.custom?.length;
            }
            await new Promise((resolve) => setTimeout(resolve, 200));
            return false;
          },
        }),
        testCase === "secret" && answerLength.value !== undefined
          ? h("p", `Submitted characters: ${answerLength.value}`)
          : null,
      ],
  ]),
});
function getService(service: unknown) {
  if (service === UiKimiGoalService) return goalSession;
  if (service === UiNotificationService) return notifications;
}
app.provide(scopeKey, { get: getService, getOptional: getService } as never);
app.mount("#app");
