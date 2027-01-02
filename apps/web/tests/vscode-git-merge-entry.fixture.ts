import { VscodeConfigService } from "@harness/vscode-config";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { appScope } from "./app-scope.ts";

type Dispatcher = { execute(command: string, args: unknown[]): Promise<unknown> };
const dispatches: { command: string; options: unknown; settled: boolean; error?: string }[] = [];
let restore: (() => void) | undefined;

export function configure() {
  appScope().get(VscodeConfigService).set("git.mergeEditor", false);
}

export function observeMergeDispatch() {
  restore?.();
  const host = appScope().get(ExtensionHostClientService) as unknown as {
    active: { value?: { client: { mainCommands: Dispatcher } } };
  };
  const commands = host.active.value!.client.mainCommands;
  const execute = commands.execute;
  dispatches.length = 0;
  commands.execute = async (command, args) => {
    const entry = command === "_open.mergeEditor"
      ? { command, options: args[0], settled: false, error: undefined as string | undefined }
      : undefined;
    if (entry) dispatches.push(entry);
    try {
      return await execute.call(commands, command, args);
    } catch (error) {
      if (entry) entry.error = String(error);
      throw error;
    } finally {
      if (entry) entry.settled = true;
    }
  };
  restore = () => { commands.execute = execute; };
}

export function mergeDispatchSnapshot() { return dispatches; }
export function stopObserving() { restore?.(); restore = undefined; }
