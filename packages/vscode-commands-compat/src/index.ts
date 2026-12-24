import { inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import type { Disposable } from "@harness/vscode-types";
import { effectScope } from "vue";

export class VscodeCommandsCompatService {
  private readonly commands = inject(UiCommandsService);

  registerCommand(command: string, callback: (...args: any[]) => unknown): Disposable {
    const scope = effectScope();
    scope.run(() => {
      this.commands.useCommand(command, callback);
    });
    return { dispose: () => scope.stop() };
  }

  async executeCommand<T = unknown>(command: string, ...rest: any[]): Promise<T | undefined> {
    return await this.commands.execute<T>(command, ...rest);
  }

  async getCommands(filterInternal = false): Promise<string[]> {
    const keys = this.commands.commands.value.map((item) => item.id);
    return filterInternal ? keys.filter((k) => !k.startsWith("_")) : keys;
  }
}
