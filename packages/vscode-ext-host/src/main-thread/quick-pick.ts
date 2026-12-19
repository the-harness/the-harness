import type {
  PickerButton,
  PickerController,
  PickerState,
  QuickPickItem,
  UiQuickInputService,
} from "@harness/ui-quick-input";

interface WireItem extends QuickPickItem {
  readonly wireId: string;
  readonly buttons?: readonly WireButton[];
}
interface WireButton extends PickerButton { readonly wireId: string }
interface WireState extends Omit<PickerState<WireItem>, "buttons"> {
  readonly buttons: readonly WireButton[];
}

export function createMainThreadQuickPick(
  service: UiQuickInputService,
  emit: (command: string, payload: unknown) => void,
) {
  const entries = new Map<string, { generation: number; picker: PickerController<WireItem> }>();
  let disposed = false;
  const normalize = (state: WireState): PickerState<WireItem> => {
    const items = new Map(state.items.map(item => [item.wireId, item]));
    const select = (selected: readonly WireItem[]) => selected.flatMap(item => {
      const current = items.get(item.wireId);
      return current ? [current] : [];
    });
    return { ...state, activeItems: select(state.activeItems), selectedItems: select(state.selectedItems) };
  };
  return {
    handle(method: string, args: unknown[]): boolean {
      if (!["window.showLiveQuickPick", "window.updateQuickPick", "window.hideLiveQuickPick", "window.disposeLiveQuickPick"].includes(method)) return false;
      const [id, generation, raw] = args as [string, number, WireState];
      if (disposed) return true;
      const current = entries.get(id);
      if (method === "window.disposeLiveQuickPick") {
        entries.delete(id);
        current?.picker.dispose();
        return true;
      }
      if (method === "window.showLiveQuickPick") {
        if (current && generation <= current.generation) return true;
        const send = (type: string, data: object = {}) => {
          const entry = entries.get(id);
          if (entry?.generation === generation)
            emit("__win.quickPick", { id, generation, type, ...data });
        };
        const picker = service.createPicker(normalize(raw), {
          onValueChange: value => send("value", { value }),
          onActiveChange: items => send("active", { ids: items.map(item => item.wireId) }),
          onSelectionChange: items => send("selection", { ids: items.map(item => item.wireId) }),
          onAccept: () => send("accept", {
            ids: picker.state.selectedItems.map(item => item.wireId),
          }),
          onHide: () => send("hide"),
          onButton: button => send("button", { buttonId: (button as WireButton).wireId }),
          onItemButton: (item, button) => send("itemButton", {
            itemId: item.wireId,
            buttonId: (button as WireButton).wireId,
          }),
        });
        entries.set(id, { generation, picker });
        current?.picker.dispose();
        picker.show();
      } else if (current?.generation === generation) {
        if (method === "window.updateQuickPick") current.picker.update(normalize(raw));
        else current.picker.hide();
      }
      return true;
    },
    hide() { for (const entry of entries.values()) entry.picker.hide(); },
    dispose() {
      disposed = true;
      for (const entry of entries.values()) entry.picker.dispose();
      entries.clear();
    },
  };
}
