import type { Range } from "./geometry.ts";
import type { Location } from "./language-values.ts";

export const DebugConfigurationProviderTriggerKind = { Initial: 1, Dynamic: 2 } as const;
export class DebugAdapterExecutable {
  options?: { cwd?: string; env?: Record<string, string | null> };
  constructor(public command: string, public args: string[] = [], options?: DebugAdapterExecutable["options"]) {
    this.options = options;
  }
}
export class DebugAdapterServer {
  constructor(public port: number, public host?: string) {
  }
}
export class DebugAdapterNamedPipeServer {
  constructor(public path: string) {
  }
}
export class DebugAdapterInlineImplementation {
  implementation: {
    handleMessage(message: unknown): void;
    onDidSendMessage(listener: (message: unknown) => void): { dispose(): void };
    dispose(): unknown;
  };
  constructor(implementation: DebugAdapterInlineImplementation["implementation"]) {
    this.implementation = implementation;
  }
}
export class Breakpoint {
  readonly id = crypto.randomUUID();
  enabled: boolean;
  condition?: string;
  hitCondition?: string;
  logMessage?: string;
  constructor(enabled = true, condition?: string, hitCondition?: string, logMessage?: string) {
    this.enabled = enabled;
    this.condition = condition;
    this.hitCondition = hitCondition;
    this.logMessage = logMessage;
  }
}
export class SourceBreakpoint extends Breakpoint {
  constructor(
    public location: Location,
    enabled = true,
    condition?: string,
    hitCondition?: string,
    logMessage?: string,
  ) {
    super(enabled, condition, hitCondition, logMessage);
  }
}
export class FunctionBreakpoint extends Breakpoint {
  constructor(
    public functionName: string,
    enabled = true,
    condition?: string,
    hitCondition?: string,
    logMessage?: string,
  ) {
    super(enabled, condition, hitCondition, logMessage);
  }
}

export class InlineValueText {

  constructor(readonly range: Range, readonly text: string) {
  }
}

export class InlineValueVariableLookup {
  readonly caseSensitiveLookup: boolean;

  constructor(readonly range: Range, readonly variableName?: string, caseSensitiveLookup = true) {
    this.caseSensitiveLookup = caseSensitiveLookup;
  }
}

export class InlineValueEvaluatableExpression {

  constructor(readonly range: Range, readonly expression?: string) {
  }
}

export type InlineValue =
  | InlineValueText
  | InlineValueVariableLookup
  | InlineValueEvaluatableExpression;

export interface InlineValueContext {
  readonly frameId: number;
  readonly stoppedLocation: Range;
}
