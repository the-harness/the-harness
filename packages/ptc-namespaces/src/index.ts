import { OrderedList } from "@harness/di";
import type { ContentBlock } from "@harness/llm";
import { computed, type ComputedRef, type MaybeRefOrGetter } from "reactivity";

export type PtcLogType = "inspect" | "info" | "warn" | "error";

export interface PtcLogEntry {
  readonly type: PtcLogType;
  readonly op: string;
  readonly blocks: readonly ContentBlock[];
}

export interface PtcEvaluateModuleOptions {
  readonly filename: string;
  readonly source: string;
}

export interface PtcExecutionContext {
  readonly signal: AbortSignal;
  readonly log: (entry: PtcLogEntry) => void;
  readonly evaluateModule?: (
    options: PtcEvaluateModuleOptions,
  ) => Promise<Record<string, unknown>>;
}

export interface PtcDeclaration {
  readonly declarations: MaybeRefOrGetter<string>;
  readonly requires?: readonly PtcDeclaration[];
}

export interface PtcNamespace extends PtcDeclaration {
  readonly name: string;
  readonly description?: string;
  readonly create: (ctx: PtcExecutionContext) => Record<string, unknown>;
}

export class PtcNamespacesService {
  private readonly _namespaces = new OrderedList<PtcNamespace>();
  readonly sharedDeclarations: ComputedRef<readonly PtcDeclaration[]>;

  constructor() {
    this.sharedDeclarations = computed(() => {
      const visited = new Set<PtcDeclaration>();
      const visiting = new Set<PtcDeclaration>();
      const out: PtcDeclaration[] = [];

      const visit = (decl: PtcDeclaration): void => {
        if (visited.has(decl)) return;
        if (visiting.has(decl)) {
          throw new Error("Circular dependency detected in PtcDeclaration.requires");
        }
        visiting.add(decl);
        if (decl.requires) {
          for (const dep of decl.requires) {
            visit(dep);
          }
        }
        visiting.delete(decl);
        visited.add(decl);
        out.push(decl);
      };

      for (const ns of this._namespaces.values) {
        if (!ns.requires) continue;
        for (const decl of ns.requires) {
          visit(decl);
        }
      }
      return out;
    });
  }

  get namespaces(): readonly PtcNamespace[] {
    return this._namespaces.values;
  }

  useNamespace(namespace: PtcNamespace): void {
    this._namespaces.add(namespace);
  }
}
