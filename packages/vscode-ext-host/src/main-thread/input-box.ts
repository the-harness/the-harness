import type {
  TextInputAction,
  TextInputController,
  TextInputState,
  UiQuickInputService,
} from "@harness/ui-quick-input";

interface WireAction extends TextInputAction { readonly wireId: string }
interface WireState extends TextInputState { readonly actions: readonly WireAction[] }

export function createMainThreadInputBox(
  service: UiQuickInputService,
  emit: (command: string, payload: unknown) => void,
) {
  const entries = new Map<string, { generation: number; input: TextInputController }>();
  let disposed = false;
  const normalize = (state: Partial<WireState>): Partial<TextInputState> => ({
    ...state,
    ...("title" in state && { title: state.title ?? undefined }),
    ...("placeholder" in state && { placeholder: state.placeholder ?? undefined }),
    ...("prompt" in state && { prompt: state.prompt ?? undefined }),
    ...("selection" in state && { selection: state.selection ?? undefined }),
    ...("validation" in state && { validation: state.validation ?? undefined }),
  });
  return {
    handle(method: string, args: unknown[]): boolean {
      if (!["window.showLiveInputBox", "window.updateInputBox", "window.hideLiveInputBox", "window.disposeLiveInputBox"].includes(method)) return false;
      if (disposed) return true;
      const [id, generation, state] = args as [string, number, WireState];
      const current = entries.get(id);
      if (method === "window.disposeLiveInputBox") {
        entries.delete(id);
        current?.input.dispose();
      } else if (method === "window.showLiveInputBox") {
        if (current && generation <= current.generation) return true;
        const send = (type: string, data: object = {}) => {
          if (entries.get(id)?.generation === generation)
            emit("__win.inputBox", { id, generation, type, ...data });
        };
        const input = service.createTextInput(normalize(state), {
          onValueChange: value => send("value", { value }),
          onAccept: value => send("accept", { value }),
          onHide: () => {
            if (entries.get(id)?.generation !== generation) return;
            send("hide");
            entries.delete(id);
            input.dispose();
          },
          onAction: action => send("action", { actionId: (action as WireAction).wireId }),
        });
        entries.set(id, { generation, input });
        current?.input.dispose();
        input.show();
      } else if (current?.generation === generation) {
        if (method === "window.updateInputBox") current.input.update(normalize(state));
        else current.input.hide();
      }
      return true;
    },
    hide() { for (const entry of entries.values()) entry.input.hide(); },
    dispose() {
      disposed = true;
      for (const entry of entries.values()) entry.input.dispose();
      entries.clear();
    },
  };
}
