import type { Scope } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { appScope } from "./app-scope.ts";

const owners = new Map<string, Scope>();
const calls: string[] = [];

export function registerCommands(): void {
  const scope = appScope();
  const commands = scope.get(UiCommandsService);
  for (const label of ["Alpha", "Beta", "Gamma"]) {
    const owner = scope.createChild();
    owners.set(label, owner);
    owner.run(() =>
      commands.useCommand(`test:palette:${label}`, () => calls.push(label), {
        title: `Scoped probe ${label}`,
      }),
    );
  }
}

export function retireCommand(label: string): void {
  owners.get(label)?.dispose();
}

export function invokedCommands(): readonly string[] {
  return calls;
}
