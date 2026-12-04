import { EventEmitter, InputBoxValidationSeverity, QuickInputButtonLocation, ThemeIcon, type Uri } from "@harness/vscode-types";
import type { InputValidation, TextInputState } from "@harness/ui-quick-input";
import type { ExtHostBridge } from "./bridge.ts";

interface Button {
  readonly iconPath: ThemeIcon | Uri | { light: Uri; dark: Uri };
  readonly tooltip?: string;
  readonly location?: QuickInputButtonLocation;
}
type ValidationMessage = string | { readonly message: string; readonly severity: InputBoxValidationSeverity } | undefined;
type InputEventHandler = (event: unknown) => void;
// oxlint-disable-next-line harness/no-module-state -- weakly scoped to each worker's command registry
const inputRouters = new WeakMap<ExtHostBridge["commandHandlers"], Map<string, InputEventHandler>>();

function getInputRouter(handlers: ExtHostBridge["commandHandlers"]) {
  let router = inputRouters.get(handlers);
  if (!router) {
    router = new Map();
    inputRouters.set(handlers, router);
    const active = router;
    handlers.set("__win.inputBox", raw => {
      const event = raw as { id?: string };
      if (event?.id) active.get(event.id)?.(raw);
    });
  }
  return router;
}

export function createLiveInputBox(bridge: ExtHostBridge) {
  const id = crypto.randomUUID();
  const router = getInputRouter(bridge.commandHandlers);
  const values = new EventEmitter<string>();
  const accept = new EventEmitter<void>();
  const hide = new EventEmitter<void>();
  const action = new EventEmitter<Button>();
  const emitters = [values, accept, hide, action];
  let generation = 0;
  let visible = false;
  let disposed = false;
  let deliveryDepth = 0;
  function fire<V>(emitter: EventEmitter<V>, value: V) {
    deliveryDepth++;
    try { emitter.fire(value); }
    finally {
      deliveryDepth--;
      if (disposed && deliveryDepth === 0) emitters.forEach(entry => entry.dispose());
    }
  }
  let nextId = 0;
  const actionIds = new WeakMap<Button, string>();
  const actions = new Map<string, Button>();
  const state = {
    value: "", title: undefined as string | undefined, placeholder: undefined as string | undefined,
    prompt: undefined as string | undefined, valueSelection: undefined as readonly [number, number] | undefined,
    validationMessage: undefined as ValidationMessage, buttons: [] as readonly Button[],
    ignoreFocusOut: false, enabled: true, busy: false, password: false,
  };
  function validation(): InputValidation {
    const value = state.validationMessage;
    if (typeof value === "string") return value ? { message: value, severity: "error" } : undefined;
    if (!value) return undefined;
    return {
      message: value.message,
      severity: value.severity === InputBoxValidationSeverity.Error ? "error" :
        value.severity === InputBoxValidationSeverity.Warning ? "warning" : "info",
    };
  }
  function wire() {
    actions.clear();
    return {
      value: state.value, title: state.title, placeholder: state.placeholder, prompt: state.prompt,
      selection: state.valueSelection ? [...state.valueSelection] as const : undefined,
      validation: validation(), ignoreFocusOut: state.ignoreFocusOut, enabled: state.enabled,
      busy: state.busy, password: state.password,
      actions: state.buttons.map(button => {
        let wireId = actionIds.get(button);
        if (!wireId) { wireId = String(++nextId); actionIds.set(button, wireId); }
        actions.set(wireId, button);
        return {
          wireId, tooltip: button.tooltip,
          icon: button.iconPath instanceof ThemeIcon ? `i-codicon-${button.iconPath.id}` : "i-codicon-circle-outline",
          placement: button.location === QuickInputButtonLocation.Inline ? "after-field" :
            button.location === QuickInputButtonLocation.Input ? "in-field" : "header",
        };
      }),
    } satisfies TextInputState;
  }
  let pendingSend = Promise.resolve();
  const send = (method: string, ...args: unknown[]) => {
    const requestGeneration = generation;
    pendingSend = pendingSend.then(async () => {
      await bridge.callMain(method, id, requestGeneration, ...args);
    }).catch(() => undefined);
  };
  function setValue(value: string) {
    if (state.value === value) return;
    state.value = value;
    fire(values, value);
  }
  const handleEvent: InputEventHandler = raw => {
    const event = raw as { generation: number; type: string; value?: string; actionId?: string };
    if (disposed || !visible || event.generation !== generation) return;
    if (event.type === "value") setValue(event.value ?? "");
    else if (event.type === "accept") {
      const snapshot = event.value ?? state.value;
      setValue(snapshot);
      const message = validation();
      if (!disposed && visible && state.enabled && !(typeof message === "object" && message.severity === "error"))
        fire(accept, undefined);
    }
    else if (event.type === "hide") { visible = false; router.delete(id); fire(hide, undefined); }
    else if (event.type === "action") {
      const button = actions.get(event.actionId ?? "");
      if (button && state.buttons.includes(button)) fire(action, button);
    }
  };
  const api = {
    ...state,
    get placeHolder() { return state.placeholder; },
    set placeHolder(value: string | undefined) { Reflect.set(api, "placeholder", value); },
    onDidChangeValue: values.event, onDidAccept: accept.event,
    onDidHide: hide.event, onDidTriggerButton: action.event,
    show() {
      if (disposed || visible) return;
      visible = true; generation++;
      router.set(id, handleEvent);
      send("window.showLiveInputBox", wire());
    },
    hide() {
      if (disposed || !visible) return;
      visible = false; router.delete(id); send("window.hideLiveInputBox"); fire(hide, undefined);
    },
    dispose() {
      if (disposed) return;
      disposed = true; router.delete(id);
      if (visible) {
        visible = false; send("window.hideLiveInputBox"); fire(hide, undefined);
      }
      send("window.disposeLiveInputBox");
      if (deliveryDepth === 0) emitters.forEach(emitter => emitter.dispose());
      actions.clear();
    },
  };
  for (const key of Object.keys(state) as (keyof typeof state)[]) {
    Object.defineProperty(api, key, {
      enumerable: true, get: () => state[key], set(value: typeof state[keyof typeof state]) {
        if (disposed || (key !== "valueSelection" && state[key] === value)) return;
        const snapshot = Array.isArray(value) ? [...value] :
          key === "validationMessage" && value && typeof value === "object" ? { ...value } : value;
        Reflect.set(state, key, snapshot);
        if (visible) {
          const nativeKey = key === "valueSelection" ? "selection" :
            key === "validationMessage" ? "validation" : key === "buttons" ? "actions" : key;
          const current = wire();
          send("window.updateInputBox", { [nativeKey]: current[nativeKey] ?? null });
        }
        else if (key === "buttons") actions.clear();
        if (key === "value") fire(values, state.value);
      },
    });
  }
  return api;
}
