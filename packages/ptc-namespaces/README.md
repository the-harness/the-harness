```ts
type PtcLogType = "inspect" | "info" | "warn" | "error";

interface PtcLogEntry {
  readonly type: PtcLogType;
  readonly op: string;
  readonly blocks: readonly ContentBlock[];
}

interface PtcEvaluateModuleOptions {
  readonly filename: string;
  readonly source: string;
}

interface PtcExecutionContext {
  readonly signal: AbortSignal;
  readonly log: (entry: PtcLogEntry) => void;
  readonly evaluateModule?: (options: PtcEvaluateModuleOptions) => Promise<Record<string, unknown>>;
}

interface PtcDeclaration {
  readonly declarations: MaybeRefOrGetter<string>;
  readonly requires?: readonly PtcDeclaration[];
}

interface PtcNamespace extends PtcDeclaration {
  readonly name: string;
  readonly description?: string;
  readonly create: (ctx: PtcExecutionContext) => Record<string, unknown>;
}

class PtcNamespacesService {
  readonly namespaces: readonly PtcNamespace[]; // shallowReactive via OrderedList
  readonly sharedDeclarations: ComputedRef<readonly PtcDeclaration[]>; // topologically sorted, deduplicated DAG of active namespace requires
  useNamespace(namespace: PtcNamespace): void; // registers a global SDK namespace in the current EffectScope
}

// ./schema
function normalizeJsIdentifier(name: string): string;
function renderJsonSchemaToTs(schema: Record<string, unknown>, depth?: number): string;

// ./setups
const usePtcNamespace: (namespace: PtcNamespace) => void; // registers a PtcNamespace in the current EffectScope
```
