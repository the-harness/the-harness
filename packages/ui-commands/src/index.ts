import {
  computed,
  getCurrentScope,
  onScopeDispose,
  shallowRef,
  type ComputedRef,
  type EffectScope,
} from "vue";
import type { MenuShortcut } from "@harness/ui-menu";

export interface CommandMeta {
  readonly title?: string;
  readonly category?: string;
  readonly icon?: string;
  readonly shortcut?: MenuShortcut;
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
  private readonly registry = new Map<string, RegisteredCommand>();
  private readonly version = shallowRef(0);

  readonly commands: ComputedRef<readonly CommandEntry[]> = computed(() => {
    void this.version.value;
    const list: CommandEntry[] = [];
    for (const entry of this.registry.values()) {
      if (entry.owner.active) list.push(entry.command);
    }
    return list;
  });

  constructor() {
    onScopeDispose(() => {
      if (this.registry.size > 0) {
        this.registry.clear();
        this.version.value += 1;
      }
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
    const entry: RegisteredCommand = { command, handler, owner };
    onScopeDispose(() => {
      if (this.registry.get(id) === entry) {
        this.registry.delete(id);
        this.version.value += 1;
      }
    });
    this.registry.set(id, entry);
    this.version.value += 1;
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
