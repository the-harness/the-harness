import { notifyMain, scheduleNotifyFlush, type ExtHostBridge } from "./bridge.ts";
import { EventEmitter, Position, Range, Uri } from "./types.ts";
import { reviveTextDocument } from "./document.ts";

type Command = { command: string; title?: string; tooltip?: string; arguments?: unknown[] };
type ActionButton = {
  command: Command;
  secondaryCommands?: Command[][];
  enabled?: boolean;
  description?: string;
};
type ResourceState = {
  resourceUri: Uri;
  command?: Command;
  decorations?: unknown;
  contextValue?: string;
};
let scmCounter = 0;

export function createScmNamespace(
  bridge: ExtHostBridge,
  executeCommand: (id: string, ...args: unknown[]) => Promise<unknown>,
) {
  const sources = new Map<
    string,
    { updateInput(value: string): void; select(value: boolean): void; inputBox: unknown }
  >();
  const menuTargets = new Map<string, object>();
  bridge.commandHandlers.set("__scm.runMenu", (command, handle) => {
    const target = menuTargets.get(String(handle));
    if (target) return executeCommand(String(command), target);
  });
  const identities = new WeakMap<object, { handle: string; disposed: EventEmitter<void> }>();
  bridge.commandHandlers.set("__scm.inputChanged", (handle, value) =>
    sources.get(String(handle))?.updateInput(String(value)),
  );
  bridge.commandHandlers.set("__scm.selectionChanged", (handle, value) =>
    sources.get(String(handle))?.select(Boolean(value)),
  );
  return {
    get inputBox() {
      return [...sources.values()].at(-1)?.inputBox;
    },
    createSourceControl(
      id: string,
      label: string,
      rootUri?: Uri,
      iconPath?: unknown,
      parent?: object,
    ) {
      const parentState = parent ? identities.get(parent) : undefined;
      if (parent && !parentState)
        throw new Error("Source control parent was not created by this extension host");
      const handle = `scm-${++scmCounter}`;
      const disposal = new EventEmitter<void>();
      const parentDisposal = new EventEmitter<void>();
      const parentSubscription = parentState?.disposed.event(() => parentDisposal.fire());
      const selection = new EventEmitter<boolean>();
      const inputChange = new EventEmitter<string>();
      const commands = new Map<string, Command>();
      let nextTarget = 0;
      const groups = new Map<string, { dispose(): void }>();
      const inputUri = Uri.from({ scheme: "vscode-scm", path: `/${handle}/input` });
      const inputSnapshot = {
        uri: inputUri.toJSON(),
        text: "",
        version: 1,
        languageId: "scminput",
        isDirty: false,
        eol: 1 as const,
      };
      bridge.commandHandlers.get("__ws.onDidOpenTextDocument")?.(inputSnapshot);
      const inputDocument = reviveTextDocument(bridge, inputSnapshot);
      let disposed = false;
      let selected = false;
      let value = "";
      let placeholder = "";
      let enabled = true;
      let visible = true;
      let acceptInputCommand: Command | undefined;
      let actionButton: ActionButton | undefined;
      let count: number | undefined;
      let commitTemplate: string | undefined;
      let statusBarCommands: Command[] | undefined;
      let contextValue: string | undefined;
      let activeRepositoryName: string | undefined;
      const convertCommand = (slot: string, command: Command | undefined, resource = false) => {
        const name = `__scm.command.${handle}.${slot}`;
        if (!command) {
          if (commands.delete(slot)) {
            bridge.commandHandlers.delete(name);
            notifyMain(bridge, "commands.unregister", name);
          }
          return undefined;
        }
        if (!commands.has(slot)) {
          bridge.commandHandlers.set(name, () => {
            const { command, arguments: args = [] } = commands.get(slot)!;
            const openEditor = ["vscode.open", "vscode.diff", "vscode.changes"].includes(command);
            return executeCommand(command, ...args, ...(resource && !openEditor ? [false] : []));
          });
          notifyMain(bridge, "commands.register", name);
        }
        commands.set(slot, command);
        return { command: name, title: command.title, tooltip: command.tooltip };
      };
      let pendingInputBoxPatch: Record<string, unknown> | undefined;
      const flushInputBox = () => {
        const patch = pendingInputBoxPatch;
        pendingInputBoxPatch = undefined;
        if (!disposed && patch) notifyMain(bridge, "scm.inputBox", handle, patch);
      };
      const queueInputBox = (patch: Record<string, unknown>) => {
        if (disposed) return;
        if (!pendingInputBoxPatch) {
          pendingInputBoxPatch = { ...patch };
          scheduleNotifyFlush(bridge, flushInputBox);
        } else {
          Object.assign(pendingInputBoxPatch, patch);
        }
      };
      let pendingProviderPatch: Record<string, unknown> | undefined;
      const flushProvider = () => {
        const patch = pendingProviderPatch;
        pendingProviderPatch = undefined;
        if (!disposed && patch) notifyMain(bridge, "scm.updateProvider", handle, patch);
      };
      const queueProvider = (patch: Record<string, unknown>) => {
        if (disposed) return;
        if (!pendingProviderPatch) {
          pendingProviderPatch = { ...patch };
          scheduleNotifyFlush(bridge, flushProvider);
        } else {
          Object.assign(pendingProviderPatch, patch);
        }
      };
      const updateInput = (next: string) => {
        if (value === next) return;
        const previous = value;
        const end = inputDocument.positionAt(previous.length);
        value = next;
        const snapshot = {
          ...inputDocument.toJSON(),
          text: value,
          version: inputDocument.version + 1,
        };
        bridge.commandHandlers.get("__ws.onDidChangeTextDocument")?.({
          document: snapshot,
          contentChanges: [
            {
              range: new Range(new Position(0, 0), end),
              rangeOffset: 0,
              rangeLength: previous.length,
              text: value,
            },
          ],
        });
        inputChange.fire(value);
      };
      const inputBox = {
        get value() {
          return value;
        },
        set value(next: string) {
          updateInput(next);
          queueInputBox({ value });
        },
        get placeholder() {
          return placeholder;
        },
        set placeholder(next: string) {
          placeholder = next;
          queueInputBox({ placeholder });
        },
        get enabled() {
          return enabled;
        },
        set enabled(next: boolean) {
          enabled = next;
          queueInputBox({ enabled });
        },
        get visible() {
          return visible;
        },
        set visible(next: boolean) {
          visible = next;
          queueInputBox({ visible });
        },
        document: inputDocument,
        onDidChange: inputChange.event,
      };
      sources.set(handle, {
        inputBox,
        updateInput,
        select(next) {
          if (selected !== next) {
            selected = next;
            selection.fire(next);
          }
        },
      });
      notifyMain(bridge, "scm.create", handle, id, label, rootUri?.fsPath, {
        rootUri: rootUri?.toJSON(),
        iconPath,
        parent: parentState?.handle,
      });
      const source = {
        id,
        label,
        rootUri,
        inputBox,
        onDidDisposeParent: parentDisposal.event,
        get contextValue() {
          return contextValue;
        },
        set contextValue(next: string | undefined) {
          contextValue = next;
          queueProvider({ contextValue: next ?? null });
        },
        get activeRepositoryName() {
          return activeRepositoryName;
        },
        set activeRepositoryName(next: string | undefined) {
          activeRepositoryName = next;
          queueProvider({ activeRepositoryName: next ?? null });
        },
        get selected() {
          return selected;
        },
        onDidChangeSelection: selection.event,
        get count() {
          return count;
        },
        set count(next: number | undefined) {
          count = next;
          queueProvider({ count: next ?? null });
        },
        get commitTemplate() {
          return commitTemplate;
        },
        set commitTemplate(next: string | undefined) {
          commitTemplate = next;
          queueProvider({ commitTemplate: next ?? null });
        },
        get acceptInputCommand() {
          return acceptInputCommand;
        },
        set acceptInputCommand(next: Command | undefined) {
          acceptInputCommand = next;
          notifyMain(bridge, "scm.acceptInputCommand", handle, convertCommand("accept", next));
        },
        get actionButton() {
          return actionButton;
        },
        set actionButton(next: ActionButton | undefined) {
          for (const slot of commands.keys())
            if (slot === "actionButton" || slot.startsWith("actionButton."))
              convertCommand(slot, undefined);
          actionButton = next;
          queueProvider({
            actionButton: next
              ? {
                  command: convertCommand("actionButton", next.command)!,
                  secondaryCommands: next.secondaryCommands?.map((group, groupIndex) =>
                    group
                      .map((command, commandIndex) =>
                        convertCommand(`actionButton.${groupIndex}.${commandIndex}`, command),
                      )
                      .filter((command): command is NonNullable<typeof command> => command !== undefined),
                  ),
                  enabled: next.enabled,
                  description: next.description,
                }
              : null,
          });
        },
        get statusBarCommands() {
          return statusBarCommands;
        },
        set statusBarCommands(next: Command[] | undefined) {
          for (const slot of commands.keys())
            if (slot.startsWith("status.")) convertCommand(slot, undefined);
          statusBarCommands = next;
          queueProvider({
            statusBarCommands:
              next?.map((command, index) => convertCommand(`status.${index}`, command)) ?? [],
          });
        },
        createResourceGroup(groupId: string, groupLabel: string) {
          groups.get(groupId)?.dispose();
          const menuTarget = `${handle}.group.${++nextTarget}`;
          notifyMain(bridge, "scm.createGroup", handle, groupId, groupLabel, menuTarget);
          let states: ResourceState[] = [];
          let currentLabel = groupLabel;
          let hideWhenEmpty = false;
          let groupDisposed = false;
          const resourceSlots: string[] = [];
          let pendingGroupPatch: Record<string, unknown> | undefined;
          let pendingResources: unknown[] | undefined;
          const flushGroupPatch = () => {
            const patch = pendingGroupPatch;
            pendingGroupPatch = undefined;
            if (!groupDisposed && !disposed && patch)
              notifyMain(bridge, "scm.updateGroup", handle, groupId, patch);
          };
          const queueGroupPatch = (patch: Record<string, unknown>) => {
            if (groupDisposed || disposed) return;
            if (!pendingGroupPatch) {
              pendingGroupPatch = { ...patch };
              scheduleNotifyFlush(bridge, flushGroupPatch);
            } else {
              Object.assign(pendingGroupPatch, patch);
            }
          };
          const flushResources = () => {
            const resources = pendingResources;
            pendingResources = undefined;
            if (!groupDisposed && !disposed && resources !== undefined)
              notifyMain(bridge, "scm.setResources", handle, groupId, resources);
          };
          const clearResources = () => {
            for (const slot of resourceSlots.splice(0)) {
              menuTargets.delete(slot);
              convertCommand(slot, undefined);
            }
          };
          const group = {
            id: groupId,
            get label() {
              return currentLabel;
            },
            set label(next: string) {
              currentLabel = next;
              queueGroupPatch({ label: next });
            },
            get hideWhenEmpty() {
              return hideWhenEmpty;
            },
            set hideWhenEmpty(next: boolean) {
              hideWhenEmpty = next;
              queueGroupPatch({ hideWhenEmpty: next });
            },
            get resourceStates() {
              return states;
            },
            set resourceStates(next: ResourceState[]) {
              if (groupDisposed) return;
              clearResources();
              states = next.slice();
              const resources = states.map((state) => {
                const slot = `${handle}.resource.${++nextTarget}`;
                menuTargets.set(slot, state);
                const command = convertCommand(slot, state.command, true);
                resourceSlots.push(slot);
                return {
                  menuTarget: slot,
                  resourceUri: state.resourceUri.toJSON(),
                  command,
                  decorations: state.decorations,
                  contextValue: state.contextValue,
                };
              });
              const schedule = pendingResources === undefined;
              pendingResources = resources;
              if (schedule) scheduleNotifyFlush(bridge, flushResources);
            },
            dispose() {
              if (groupDisposed) return;
              groupDisposed = true;
              pendingGroupPatch = undefined;
              pendingResources = undefined;
              clearResources();
              menuTargets.delete(menuTarget);
              groups.delete(groupId);
              notifyMain(bridge, "scm.disposeGroup", handle, groupId);
            },
          };
          menuTargets.set(menuTarget, group);
          groups.set(groupId, group);
          return group;
        },
        dispose() {
          if (disposed) return;
          disposed = true;
          pendingInputBoxPatch = undefined;
          pendingProviderPatch = undefined;
          disposal.fire();
          disposal.dispose();
          parentSubscription?.dispose();
          parentDisposal.dispose();
          menuTargets.delete(handle);
          identities.delete(source);
          for (const group of groups.values()) group.dispose();
          for (const slot of commands.keys()) convertCommand(slot, undefined);
          sources.delete(handle);
          selection.dispose();
          inputChange.dispose();
          bridge.commandHandlers.get("__ws.onDidCloseTextDocument")?.(inputDocument.toJSON());
          notifyMain(bridge, "scm.dispose", handle);
        },
      };
      menuTargets.set(handle, source);
      identities.set(source, { handle, disposed: disposal });
      return source;
    },
  };
}
