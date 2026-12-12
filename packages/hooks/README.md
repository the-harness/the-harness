```ts
class HookSlot<TInput, TResult = void> {
  use(handler: HookHandler<TInput, TResult>): void; // requires an active EffectScope; registers the handler in that Scope and unregisters on dispose
  run(
    input: TInput,
    ...args: [TResult] extends [void]
      ? [terminal?: HookTerminal<TInput, TResult>]
      : [terminal: HookTerminal<TInput, TResult>]
  ): TResult; // executes handlers in onion order converging on terminal; when called inside setup, changes to the handler list rerun that setup
}
```
