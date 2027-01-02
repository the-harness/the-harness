import { inject } from "@harness/di";
import type { Ref } from "reactivity";
import { AutomationService } from "./service.ts";
import { AutomationState } from "./state.ts";
import type {
  AutomationDefinition,
  AutomationRunInfo,
  CronScheduleOptions,
  RunAutomationOptions,
} from "./types.ts";

export { AutomationService, logAutomation } from "./service.ts";
export { AutomationState } from "./state.ts";
export type {
  AutomationDefinition,
  AutomationHealthStatus,
  AutomationMisfirePolicy,
  AutomationRunInfo,
  AutomationRunStatus,
  AutomationSnapshot,
  CronScheduleOptions,
  RunAutomationOptions,
} from "./types.ts";

export function defineAutomation(definition: AutomationDefinition): AutomationDefinition {
  return definition;
}

export function useAutomation(definition: AutomationDefinition): () => void {
  return inject(AutomationService).useAutomation(definition);
}

export function useAutomationState<T extends AutomationState>(initial: () => T): Ref<T> {
  return inject(AutomationService).useAutomationState(initial);
}

export function useCron(
  options: CronScheduleOptions,
  fn: (signal: AbortSignal) => Promise<void> | void,
): () => void {
  return inject(AutomationService).useCron(options, fn);
}

export function useAt(
  getTimestamp: () => number | undefined,
  fn: (signal: AbortSignal) => Promise<void> | void,
): () => void {
  return inject(AutomationService).useAt(getTimestamp, fn);
}

export function runAutomation(
  options: RunAutomationOptions,
  fn: (signal: AbortSignal) => Promise<void> | void,
): Promise<AutomationRunInfo> {
  return inject(AutomationService).runAutomation(options, fn);
}
