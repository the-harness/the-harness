import { CurrentScope, optionalInject } from "@harness/di";
import { HookSlot, type HookAnchor, type HookPosition } from "@harness/hooks";
import { useOptionalService } from "@harness/ui-di";
import {
  defineComponent,
  Fragment,
  getCurrentInstance,
  h,
  markRaw,
  type App,
  type Component,
  type FunctionalComponent,
  type SlotsType,
  type VNodeChild,
} from "vue";

export type { HookAnchor, HookPosition };

export type UiSlotComponent<TProps extends object = Record<string, never>> = Component<
  TProps,
  any,
  any,
  {},
  {},
  {},
  SlotsType<{ default?: (overrides?: Partial<TProps>) => any }>
>;

export type UiSlot<TProps extends object = Record<string, never>> = FunctionalComponent<
  TProps,
  {},
  { default?: (props: TProps) => any }
> & {
  use(component: UiSlotComponent<TProps>, position?: HookPosition): HookAnchor;
};

interface UiSlotRenderContext<TProps extends object> {
  readonly slotProps: TProps;
  readonly Next: FunctionalComponent<Partial<TProps>>;
}

class UiSlotHooks<TProps extends object> extends HookSlot<UiSlotRenderContext<TProps>, VNodeChild> {
  at(index: number) {
    return this.entries[index]?.handler;
  }

  register(render: (context: UiSlotRenderContext<TProps>) => VNodeChild, position?: HookPosition) {
    const key = Symbol();
    return this.use((context) => h(Fragment, { key }, [render(context)]), position);
  }
}

const scopeSlots = new WeakMap<CurrentScope, WeakMap<object, UiSlotHooks<any>>>();
const appFallbackSlots = new WeakMap<App, WeakMap<object, UiSlotHooks<any>>>();

function getOrCreateSlotHooks<TKey extends object, TProps extends object>(
  store: WeakMap<TKey, WeakMap<object, UiSlotHooks<any>>>,
  owner: TKey,
  token: object,
): UiSlotHooks<TProps> {
  let map = store.get(owner);
  if (map === undefined) {
    map = new WeakMap();
    store.set(owner, map);
  }
  let hooks = map.get(token);
  if (hooks === undefined) {
    hooks = new UiSlotHooks<TProps>();
    map.set(token, hooks);
  }
  return hooks;
}

function getScopeChain(scope: CurrentScope): CurrentScope[] {
  const chain: CurrentScope[] = [];
  for (let current: CurrentScope | undefined = scope; current !== undefined; current = current.parent) {
    chain.push(current);
  }
  chain.reverse();
  return chain;
}

function tryInjectCurrentScope(): CurrentScope | undefined {
  try {
    return optionalInject(CurrentScope);
  } catch {
    return undefined;
  }
}

function resolveRegisterHooks<TProps extends object>(token: object): UiSlotHooks<TProps> {
  const injectedScope = tryInjectCurrentScope();
  if (injectedScope !== undefined) {
    return getOrCreateSlotHooks(scopeSlots, injectedScope, token);
  }

  const instance = getCurrentInstance();
  if (instance !== null) {
    const scope = useOptionalService(CurrentScope);
    if (scope !== undefined) {
      return getOrCreateSlotHooks(scopeSlots, scope, token);
    }
    return getOrCreateSlotHooks(appFallbackSlots, instance.appContext.app, token);
  }

  throw new Error("UiSlot.use() must be called inside a DI Scope or Vue setup()");
}

function resolveRenderChain<TProps extends object>(
  token: object,
): readonly UiSlotHooks<TProps>[] {
  const scope = useOptionalService(CurrentScope);
  if (scope !== undefined) {
    return getScopeChain(scope).map((entry) => getOrCreateSlotHooks(scopeSlots, entry, token));
  }
  const instance = getCurrentInstance();
  if (instance !== null) {
    return [getOrCreateSlotHooks(appFallbackSlots, instance.appContext.app, token)];
  }
  throw new Error("UiSlot must be rendered inside a Vue component");
}

export function defineUiSlot<TProps extends object = Record<string, never>>(): UiSlot<TProps> {
  const token = {};

  const Step = defineComponent({
    inheritAttrs: false,
    props: ["chain", "level", "index", "slotProps", "terminal"],
    setup(props: {
      chain: readonly UiSlotHooks<TProps>[];
      level: number;
      index: number;
      slotProps: TProps;
      terminal?: (props: TProps) => VNodeChild;
    }): () => VNodeChild {
      const Next: FunctionalComponent<Partial<TProps>> = (_props, { attrs }) =>
        h(Step, {
          chain: props.chain,
          level: props.level,
          index: props.index + 1,
          slotProps: { ...props.slotProps, ...attrs },
          terminal: props.terminal,
        });
      Next.inheritAttrs = false;

      return () => {
        const hooks = props.chain[props.level];
        if (hooks === undefined) {
          return props.terminal?.(props.slotProps) ?? null;
        }
        const handler = hooks.at(props.index);
        if (handler === undefined) {
          return h(Step, {
            chain: props.chain,
            level: props.level + 1,
            index: 0,
            slotProps: props.slotProps,
            terminal: props.terminal,
          });
        }
        return handler({ slotProps: props.slotProps, Next }, () => h(Next));
      };
    },
  });

  const Root = defineComponent({
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      const chain = resolveRenderChain<TProps>(token);
      return () =>
        h(Step, {
          chain,
          level: 0,
          index: 0,
          slotProps: { ...attrs } as TProps,
          terminal: slots.default,
        });
    },
  }) as unknown as FunctionalComponent<TProps, {}, { default?: (props: TProps) => any }>;

  return Object.assign(Root, {
    use(component: UiSlotComponent<TProps>, position?: HookPosition): HookAnchor {
      const hooks = resolveRegisterHooks<TProps>(token);
      const raw = markRaw(component);
      return hooks.register(
        ({ slotProps, Next }) =>
          h(raw as Component, slotProps, {
            default: (overrides?: Partial<TProps>) => h(Next as Component, overrides),
          }),
        position,
      );
    },
  });
}

export const ChatInputNotificationSlot = defineUiSlot<{ readonly sessionId?: string }>();
export const StatusBarSlot = defineUiSlot();
export const ViewProgressSlot = defineUiSlot<{ readonly viewId: string }>();
