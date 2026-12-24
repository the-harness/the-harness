import { OrderedList, trackSetupDependency, withoutInjectionContext } from "@harness/di";
import { getCurrentScope } from "reactivity";

export type HookNext<TInput, TResult> = (input?: TInput) => TResult;

export type HookHandler<TInput, TResult = void> = (
  input: TInput,
  next: HookNext<TInput, TResult>,
) => TResult;

export type HookTerminal<TInput, TResult> = (input: TInput) => TResult;

export class HookSlot<TInput, TResult = void> {
  private readonly handlers = new OrderedList<HookHandler<TInput, TResult>>();

  use(handler: HookHandler<TInput, TResult>): void {
    if (!getCurrentScope()?.active) {
      throw new Error("HookSlot.use() requires an active EffectScope");
    }
    this.handlers.add(handler);
  }

  protected handlerAt(index: number): HookHandler<TInput, TResult> | undefined {
    return this.handlers.at(index);
  }

  run(
    input: TInput,
    ...args: [TResult] extends [void]
      ? [terminal?: HookTerminal<TInput, TResult>]
      : [terminal: HookTerminal<TInput, TResult>]
  ): TResult {
    const [terminal] = args;
    // Copied so registrations and disposals during the chain do not affect an in-flight run.
    const snapshot = trackSetupDependency(() => [...this.handlers.values]);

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

    return withoutInjectionContext(() => dispatch(0, input)());
  }
}
