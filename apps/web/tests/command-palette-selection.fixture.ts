import type { Scope } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiNotificationService } from "@harness/ui-notifications";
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

export function replaceCommandWhenAccepted(label: string): void {
  document.addEventListener(
    "focusin",
    () => {
      retireCommand(label);
      const scope = appScope();
      const commands = scope.get(UiCommandsService);
      const owner = scope.createChild();
      owners.set(label, owner);
      owner.run(() =>
        commands.useCommand(`test:palette:${label}`, () => {
          calls.push(`${label} replacement`);
          scope.get(UiNotificationService).notify("Replacement command executed", 0);
        }, {
          title: `Scoped probe ${label} replacement`,
        }),
      );
    },
    { once: true },
  );
}
