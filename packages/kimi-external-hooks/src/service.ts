import { getCurrentScope, onScopeDispose, shallowReactive } from "reactivity";
import { dedupeHooks, firstBlockDecision, matchesHook, runHookProcess } from "./runner.ts";
import type {
  ExternalHookDef,
  ExternalHookTriggerArgs,
  HookBlockDecision,
  HookEventType,
  HookResult,
} from "./types.ts";

export type ExternalHookSource = readonly ExternalHookDef[] | (() => readonly ExternalHookDef[]);

export class KimiExternalHooksService {
  private readonly sources = shallowReactive(new Set<() => readonly ExternalHookDef[]>());

  useHooks(source: ExternalHookSource): void {
    if (getCurrentScope()?.active !== true) {
      throw new Error("useHooks() requires an active EffectScope");
    }
    const getter = typeof source === "function" ? source : () => source;
    this.sources.add(getter);
    onScopeDispose(() => {
      this.sources.delete(getter);
    });
  }

  private matchedHooks(event: HookEventType): ExternalHookDef[] {
    const collected: ExternalHookDef[] = [];
    for (const getter of this.sources) {
      for (const hook of getter()) {
        if (hook.event === event) collected.push(hook);
      }
    }
    return collected;
  }

  hasHooksFor(event: HookEventType): boolean {
    return this.matchedHooks(event).length > 0;
  }

  async trigger(
    event: HookEventType,
    args: ExternalHookTriggerArgs = {},
  ): Promise<readonly HookResult[]> {
    const matcherValue = args.matcherValue ?? "";
    const matched = dedupeHooks(
      this.matchedHooks(event).filter((hook) => matchesHook(hook.matcher, matcherValue)),
    );
    if (matched.length === 0) return [];
    return Promise.all(matched.map((hook) => runHookProcess(event, hook, args)));
  }

  async triggerBlock(
    event: HookEventType,
    args: ExternalHookTriggerArgs = {},
  ): Promise<HookBlockDecision | undefined> {
    const results = await this.trigger(event, args);
    return firstBlockDecision(event, results);
  }
}
