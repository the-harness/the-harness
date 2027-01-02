/* UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: QuickPick. Adaptation: local prefix dispatch over UiQuickAccessService providers. */
import {
  computed,
  effectScope,
  onScopeDispose,
  ref,
  shallowReactive,
  toValue,
  watch,
  type EffectScope,
  type Ref,
} from "vue";
import type {
  QuickAccessItem,
  QuickAccessProvider,
  QuickAccessProviderResult,
  UiQuickAccessService,
} from "@harness/ui-quick-access";

interface ProviderInstance {
  readonly scope: EffectScope;
  readonly result: QuickAccessProviderResult;
}

export function useQuickAccess(
  open: Ref<boolean>,
  commands: Ref<QuickAccessItem[]>,
  quickAccessService?: UiQuickAccessService,
) {
  const query = ref(">");
  const instances = shallowReactive(new Map<QuickAccessProvider, ProviderInstance>());
  let accepted = false;

  const providers = computed(() => quickAccessService?.providers.value ?? []);

  const mode = computed(() => {
    const value = query.value;
    if (value[0] === ">" || value[0] === "?") return value[0];
    const prefixed = providers.value
      .filter((provider) => provider.prefix !== "")
      .sort((a, b) => b.prefix.length - a.prefix.length);
    for (const provider of prefixed) {
      if (value.startsWith(provider.prefix)) return provider.prefix;
    }
    return "";
  });

  const activeProvider = computed(() =>
    mode.value === ">" || mode.value === "?"
      ? undefined
      : providers.value.find((provider) => provider.prefix === mode.value),
  );

  watch(
    providers,
    (list) => {
      const active = new Set(list);
      for (const [provider, instance] of instances) {
        if (!active.has(provider)) {
          instances.delete(provider);
          instance.scope.stop();
        }
      }
      for (const provider of list) {
        if (instances.has(provider)) continue;
        const scope = effectScope();
        const result = scope.run(() =>
          provider.provide({
            open: computed(() => open.value),
            active: computed(() => open.value && activeProvider.value === provider),
            query: computed(() => query.value),
            search: computed(() =>
              provider.filter === false ? "" : query.value.slice(provider.prefix.length).trim(),
            ),
          }),
        )!;
        instances.set(provider, { scope, result });
      }
    },
    { immediate: true },
  );

  onScopeDispose(() => {
    for (const instance of instances.values()) {
      instance.scope.stop();
    }
    instances.clear();
  });

  const activeInstance = computed(() =>
    activeProvider.value ? instances.get(activeProvider.value)?.result : undefined,
  );

  watch(
    open,
    (value) => {
      if (value) {
        accepted = false;
      } else if (!accepted) {
        activeInstance.value?.onCancel?.();
      }
    },
    { flush: "sync" },
  );

  watch(
    activeProvider,
    (_, previous) => {
      if (open.value && previous) {
        instances.get(previous)?.result.onCancel?.();
      }
    },
    { flush: "sync" },
  );

  const search = computed(() => {
    if (mode.value === "?") return "";
    if (mode.value === ">") return query.value.slice(1).trim();
    const provider = activeProvider.value;
    if (!provider || provider.filter === false) return "";
    return query.value.slice(provider.prefix.length).trim();
  });

  const help = computed<QuickAccessItem[]>(() => {
    const emptyPrefix = providers.value.filter((provider) => provider.prefix === "");
    const otherPrefixes = providers.value.filter((provider) => provider.prefix !== "");
    return [
      ...emptyPrefix.map((provider) => ({
        id: provider.id,
        title: provider.prefix,
        prefix: provider.prefix,
        description: provider.helpDescription,
        icon: "",
        run() {},
      })),
      {
        id: "commands",
        title: ">",
        prefix: ">",
        description: "Show and Run Commands",
        icon: "",
        run() {},
      },
      ...otherPrefixes.map((provider) => ({
        id: provider.id,
        title: provider.prefix,
        prefix: provider.prefix,
        description: provider.helpDescription,
        icon: "",
        run() {},
      })),
    ];
  });

  const items = computed<QuickAccessItem[]>(() => {
    if (mode.value === ">") return commands.value;
    if (mode.value === "?") return help.value;
    return activeInstance.value ? [...toValue(activeInstance.value.items)] : [];
  });

  const label = computed(() => {
    if (mode.value === ">") return "Search commands";
    if (mode.value === "?") return "Quick Access help";
    return activeProvider.value?.label ?? "Search";
  });

  const placeholder = computed(() => {
    if (mode.value === ">") return "Type the name of a command to run.";
    if (mode.value === "?") return "Select a Quick Access mode.";
    return activeProvider.value?.placeholder ?? "Type > for commands or ? for help.";
  });

  const emptyText = computed(() => {
    if (mode.value === ">") return "No matching commands.";
    if (mode.value === "?") return "";
    const providerEmpty = activeInstance.value?.emptyText;
    if (providerEmpty !== undefined) return toValue(providerEmpty);
    return activeProvider.value?.emptyText ?? "No results.";
  });

  const loading = computed(() =>
    activeInstance.value?.loading !== undefined ? Boolean(toValue(activeInstance.value.loading)) : false,
  );

  const hint = computed(() =>
    activeInstance.value?.hint !== undefined ? toValue(activeInstance.value.hint) : undefined,
  );

  return {
    query,
    items,
    search,
    label,
    placeholder,
    emptyText,
    loading,
    hint,
    accept: () => {
      accepted = true;
      activeInstance.value?.onAccept?.();
    },
    show(prefix: string) {
      query.value = prefix;
      open.value = true;
    },
  };
}
