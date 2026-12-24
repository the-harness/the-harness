import { EventEmitter, ThemeIcon, type Uri } from "@harness/vscode-types";
import type { PickerState, QuickPickItem } from "@harness/ui-quick-input";
import type { ExtHostBridge } from "./bridge.ts";

export interface LiveQuickPickItem extends Omit<QuickPickItem, "buttons"> { readonly kind?: number; readonly buttons?: readonly Button[] }
interface Button { readonly iconPath: ThemeIcon | Uri | { light: Uri; dark: Uri }; readonly tooltip?: string }
export const QuickInputButtons = { Back: { iconPath: new ThemeIcon("arrow-left"), tooltip: "Back" } };

type PickerEventHandler = (event: unknown) => void;
// oxlint-disable-next-line harness/no-module-state -- weakly scoped to each worker's command registry
const pickerRouters = new WeakMap<ExtHostBridge["commandHandlers"], Map<string, PickerEventHandler>>();

function getPickerRouter(handlers: ExtHostBridge["commandHandlers"]) {
  let router = pickerRouters.get(handlers);
  if (!router) {
    router = new Map();
    pickerRouters.set(handlers, router);
    const active = router;
    handlers.set("__win.quickPick", raw => {
      const event = raw as { id?: string };
      if (event?.id) active.get(event.id)?.(raw);
    });
  }
  return router;
}

export function createLiveQuickPick<T extends LiveQuickPickItem>(bridge: ExtHostBridge) {
  const id = crypto.randomUUID();
  const router = getPickerRouter(bridge.commandHandlers);
  const values = new EventEmitter<string>();
  const active = new EventEmitter<readonly T[]>();
  const selection = new EventEmitter<readonly T[]>();
  const accept = new EventEmitter<void>();
  const hide = new EventEmitter<void>();
  const button = new EventEmitter<Button>();
  const itemButton = new EventEmitter<{ item: T; button: Button }>();
  const emitters = [values, active, selection, accept, hide, button, itemButton];
  let generation = 0;
  let visible = false;
  let disposed = false;
  let deliveryDepth = 0;
  function fire<V>(emitter: EventEmitter<V>, value: V) {
    deliveryDepth++;
    try {
      emitter.fire(value);
    } finally {
      deliveryDepth--;
      if (disposed && deliveryDepth === 0) emitters.forEach(entry => entry.dispose());
    }
  }
  let nextId = 0;
  const itemIds = new WeakMap<T, string>();
  const buttonIds = new WeakMap<Button, string>();
  const objects = new Map<string, T>();
  const buttons = new Map<string, Button>();
  const identity = <V extends object>(value: V, ids: WeakMap<V, string>, objects: Map<string, V>) => {
    let key = ids.get(value);
    if (!key) { key = String(++nextId); ids.set(value, key); }
    objects.set(key, value);
    return key;
  };
  const state = {
    value: "", title: undefined as string | undefined, placeholder: undefined as string | undefined,
    busy: false, enabled: true, canSelectMany: false, ignoreFocusOut: false,
    matchOnDescription: false, matchOnDetail: false,
    items: [] as readonly T[], activeItems: [] as readonly T[], selectedItems: [] as readonly T[],
    buttons: [] as readonly Button[],
  };
  function wireButton(value: Button) {
    return {
      wireId: identity(value, buttonIds, buttons), tooltip: value.tooltip,
      icon: value.iconPath instanceof ThemeIcon ? `i-codicon-${value.iconPath.id}` : "i-codicon-circle-outline",
    };
  }
  function wire() {
    objects.clear(); buttons.clear();
    const items = state.items.map(item => ({
      wireId: identity(item, itemIds, objects), label: item.label ?? "", description: item.description,
      detail: item.detail, picked: item.picked, separator: item.kind === -1 || item.separator,
      alwaysShow: item.alwaysShow, buttons: item.buttons?.map(wireButton),
    }));
    const select = (selected: readonly T[]) => selected.flatMap(item => {
      const wireId = itemIds.get(item);
      const found = items.find(candidate => candidate.wireId === wireId);
      return found ? [found] : [];
    });
    return {
      items, value: state.value, title: state.title, placeholder: state.placeholder,
      busy: state.busy, enabled: state.enabled, multiple: state.canSelectMany,
      ignoreFocusOut: state.ignoreFocusOut, matchDescription: state.matchOnDescription,
      matchDetail: state.matchOnDetail, activeItems: select(state.activeItems),
      selectedItems: select(state.selectedItems), buttons: state.buttons.map(wireButton),
    } satisfies PickerState<QuickPickItem>;
  }
  let pendingSend = Promise.resolve();
  const send = (method: string, ...args: unknown[]) => {
    const requestGeneration = generation;
    pendingSend = pendingSend.then(async () => {
      await bridge.callMain(method, id, requestGeneration, ...args);
    }).catch(() => undefined);
  };
  const sameItems = (left: readonly T[], right: readonly T[]) =>
    left.length === right.length && left.every((item, index) => item === right[index]);
  router.set(id, raw => {
    const event = raw as { generation: number; type: string; value?: string; ids?: string[]; buttonId?: string; itemId?: string };
    if (disposed || !visible || event.generation !== generation) return;
    if ((event.type === "active" || event.type === "selection" || event.type === "accept") &&
        event.ids?.some(key => !objects.has(key))) return;
    const resolve = () => (event.ids ?? []).flatMap(key => {
      const item = objects.get(key);
      return item && state.items.includes(item) ? [item] : [];
    });
    if (event.type === "value") {
      const value = event.value ?? "";
      if (state.value !== value) { state.value = value; fire(values, value); }
    }
    else if (event.type === "active") {
      const items = resolve();
      if (!sameItems(state.activeItems, items)) { state.activeItems = items; fire(active, [...items]); }
    }
    else if (event.type === "selection") {
      const items = resolve();
      if (!sameItems(state.selectedItems, items)) { state.selectedItems = items; fire(selection, [...items]); }
    }
    else if (event.type === "accept") {
      const items = resolve();
      if (!state.canSelectMany && items.length === 0) return;
      if (!sameItems(state.selectedItems, items)) {
        state.selectedItems = items;
        fire(selection, [...items]);
      }
      if (!disposed && visible) fire(accept, undefined);
    }
    else if (event.type === "hide") { visible = false; fire(hide, undefined); }
    else if (event.type === "itemButton") {
      const item = objects.get(event.itemId ?? "");
      const value = buttons.get(event.buttonId ?? "");
      if (item && state.items.includes(item) && value && item.buttons?.includes(value))
        fire(itemButton, { item, button: value });
    }
    else if (event.type === "button") {
      const value = buttons.get(event.buttonId ?? "");
      if (value && state.buttons.includes(value)) fire(button, value);
    }
  });
  const api = {
    ...state,
    get placeHolder() { return state.placeholder; },
    set placeHolder(value: string | undefined) { Reflect.set(api, "placeholder", value); },
    onDidChangeValue: values.event, onDidChangeActive: active.event,
    onDidChangeSelection: selection.event, onDidAccept: accept.event,
    onDidHide: hide.event, onDidTriggerButton: button.event,
    onDidTriggerItemButton: itemButton.event,
    show() {
      if (disposed || visible) return;
      visible = true; generation++;
      send("window.showLiveQuickPick", wire());
    },
    hide() {
      if (disposed || !visible) return;
      visible = false; send("window.hideLiveQuickPick"); fire(hide, undefined);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      router.delete(id);
      if (visible) {
        visible = false;
        send("window.hideLiveQuickPick");
        fire(hide, undefined);
      }
      send("window.disposeLiveQuickPick");
      if (deliveryDepth === 0) emitters.forEach(emitter => emitter.dispose());
      objects.clear(); buttons.clear();
    },
  };
  for (const key of Object.keys(state) as (keyof typeof state)[]) {
    Object.defineProperty(api, key, {
      enumerable: true, get: () => state[key], set(value: typeof state[keyof typeof state]) {
        if (disposed) return;
        const previous = state[key];
        const snapshot = Array.isArray(value) ? [...value] : value;
        if (previous === snapshot) return;
        if ((key === "activeItems" || key === "selectedItems") &&
            sameItems(previous as readonly T[], snapshot as readonly T[])) return;
        Reflect.set(state, key, snapshot);
        if (key === "items") {
          const isSeparator = (item: T) => item.kind === -1 || item.separator;
          state.activeItems = state.activeItems.filter(item => state.items.includes(item) && !isSeparator(item));
          state.selectedItems = state.selectedItems.filter(item => state.items.includes(item) && !isSeparator(item));
        }
        if (visible) send("window.updateQuickPick", wire());
        else if (key === "items" || key === "buttons") { objects.clear(); buttons.clear(); }
        if (key === "value") fire(values, state.value);
        else if (key === "activeItems") fire(active, [...state.activeItems]);
        else if (key === "selectedItems") fire(selection, [...state.selectedItems]);
      },
    });
  }
  return api;
}
