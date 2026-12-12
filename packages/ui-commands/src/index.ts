import {
  computed,
  getCurrentScope,
  onScopeDispose,
  reactive,
  type ComputedRef,
  type EffectScope,
} from "vue";
import type { QuickAccessShortcut } from "@harness/ui-quick-access";

export interface CommandMeta {
  readonly title?: string;
  readonly category?: string;
  readonly icon?: string;
  readonly shortcut?: QuickAccessShortcut;
}

export interface CommandEntry {
  readonly id: string;
  readonly meta?: CommandMeta;
}

interface RegisteredCommand {
  readonly command: CommandEntry;
  readonly handler: (...args: any[]) => unknown;
  readonly owner: EffectScope;
}

function isLive(entry: RegisteredCommand | undefined): entry is RegisteredCommand {
  return entry !== undefined && entry.owner.active;
}

export class UiCommandsService {
  private readonly registry = reactive(new Map<string, RegisteredCommand>());

  readonly commands: ComputedRef<readonly CommandEntry[]> = computed(() =>
    Array.from(this.registry.values())
      .filter(isLive)
      .map(({ command }) => command),
  );

  constructor() {
    onScopeDispose(() => {
      this.registry.clear();
    });
  }

  useCommand(id: string, handler: (...args: any[]) => unknown, meta?: CommandMeta): void {
    const owner = getCurrentScope();
    if (!owner?.active) {
      throw new Error("useCommand() requires an active EffectScope");
    }
    if (isLive(this.registry.get(id))) {
      throw new Error(`Command '${id}' is already registered`);
    }
    const command: CommandEntry = Object.freeze({ id, meta });
    const entry = reactive<RegisteredCommand>({ command, handler, owner });
    onScopeDispose(() => {
      if (this.registry.get(id) === entry) {
        this.registry.delete(id);
      }
    });
    this.registry.set(id, entry);
  }

  async execute<T = unknown>(command: string | CommandEntry, ...args: any[]): Promise<T | undefined> {
    const entry = this.registry.get(typeof command === "string" ? command : command.id);
    if (!isLive(entry)) return undefined;
    if (typeof command !== "string" && entry.command !== command) return undefined;
    return (await entry.handler(...args)) as T;
  }

  has(id: string): boolean {
    return isLive(this.registry.get(id));
  }
}
