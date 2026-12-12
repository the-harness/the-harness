import { trackSetupDependency } from "@harness/di";
import { getCurrentScope, onScopeDispose, shallowReactive } from "reactivity";

export type HookNext<TInput, TResult> = (input?: TInput) => TResult;

export type HookHandler<TInput, TResult = void> = (
  input: TInput,
  next: HookNext<TInput, TResult>,
) => TResult;

export type HookTerminal<TInput, TResult> = (input: TInput) => TResult;

export class HookSlot<TInput, TResult = void> {
  protected readonly entries = shallowReactive<HookHandler<TInput, TResult>[]>([]);

  use(handler: HookHandler<TInput, TResult>): void {
    if (!getCurrentScope()?.active) {
      throw new Error("HookSlot.use() requires an active EffectScope");
    }

    onScopeDispose(() => {
      const index = this.entries.indexOf(handler);
      if (index >= 0) {
        this.entries.splice(index, 1);
      }
    });

    this.entries.push(handler);
  }

  run(
    input: TInput,
    ...args: [TResult] extends [void]
      ? [terminal?: HookTerminal<TInput, TResult>]
      : [terminal: HookTerminal<TInput, TResult>]
  ): TResult {
    const [terminal] = args;
    const snapshot = trackSetupDependency(() => [...this.entries]);

    const dispatch = (index: number, current: TInput): HookNext<TInput, TResult> => {
      return (override?: TInput): TResult => {
        const nextInput = override !== undefined ? override : current;
        const handler = snapshot[index];
        if (handler === undefined) {
          if (terminal === undefined) {
            return undefined as TResult;
          }
          return terminal(nextInput);
        }
        return handler(nextInput, dispatch(index + 1, nextInput));
      };
    };

    return dispatch(0, input)();
  }
}
