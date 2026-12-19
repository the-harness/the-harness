// oxlint-disable-next-line harness/no-module-state -- per-instance storage; each instance only reaches the WeakMap of the module version that created it
const disposeCallbacks = new WeakMap<Disposable, () => unknown>();

export class Disposable {
  constructor(callOnDispose: () => unknown) {
    disposeCallbacks.set(this, callOnDispose);
  }

  static from(...disposables: { dispose(): unknown }[]): Disposable {
    return new Disposable(() => {
      for (const disposable of disposables) disposable?.dispose();
    });
  }

  dispose(): void {
    const callback = disposeCallbacks.get(this);
    disposeCallbacks.delete(this);
    callback?.();
  }
}

export type Event<T> = (
  listener: (event: T) => unknown,
  thisArgs?: unknown,
  disposables?: Disposable[],
) => Disposable;

// oxlint-disable-next-line harness/no-module-state -- per-instance storage; each instance only reaches the WeakMap of the module version that created it
const emitterState = new WeakMap<
  object,
  { listeners: Set<{ listener: (event: any) => unknown; thisArgs: unknown }>; disposed: boolean }
>();

function getEmitterState(instance: object) {
  let state = emitterState.get(instance);
  if (!state) {
    state = { listeners: new Set(), disposed: false };
    emitterState.set(instance, state);
  }
  return state;
}

export class EventEmitter<T> {
  readonly event: Event<T> = (listener, thisArgs, disposables) => {
    const state = getEmitterState(this);
    const entry = { listener, thisArgs };
    if (!state.disposed) state.listeners.add(entry);
    const disposable = new Disposable(() => state.listeners.delete(entry));
    disposables?.push(disposable);
    return disposable;
  };

  fire(event: T): void {
    const state = getEmitterState(this);
    for (const entry of [...state.listeners]) {
      if (!state.listeners.has(entry)) continue;
      try {
        entry.listener.call(entry.thisArgs, event);
      } catch (error) {
        console.error(error);
      }
    }
  }

  dispose(): void {
    const state = getEmitterState(this);
    state.disposed = true;
    state.listeners.clear();
  }
}

export interface CancellationToken {
  readonly isCancellationRequested: boolean;
  readonly onCancellationRequested: Event<unknown>;
}

export class CancellationTokenSource {
  private readonly emitter = new EventEmitter<unknown>();
  private cancelled = false;
  readonly token: CancellationToken;

  constructor() {
    const source = this;
    this.token = {
      get isCancellationRequested() {
        return source.cancelled;
      },
      onCancellationRequested(listener, thisArgs, disposables) {
        if (!source.cancelled) return source.emitter.event(listener, thisArgs, disposables);
        const timeout = setTimeout(() => {
          try {
            listener.call(thisArgs, undefined);
          } catch (error) {
            console.error(error);
          }
        }, 0);
        const disposable = new Disposable(() => clearTimeout(timeout));
        disposables?.push(disposable);
        return disposable;
      },
    };
  }

  cancel(): void {
    if (this.cancelled) return;
    this.cancelled = true;
    this.emitter.fire(undefined);
    this.emitter.dispose();
  }

  dispose(): void {
    this.emitter.dispose();
  }
}

export class CancellationError extends Error {
  constructor() {
    super("Canceled");
    this.name = "Canceled";
  }
}
