```ts
type ModelOverride =
  | string
  | {
      readonly id: string;
      readonly options?: Readonly<Record<string, unknown>>;
    };

interface SpawnSessionOptions {
  readonly name?: string; // Unique session name within the team; defaults to session-N
  readonly fork?: boolean; // Losslessly forks the caller session context while preserving InFlightDraft and pending tool calls
  readonly preset?: AgentPreset | string; // AgentPreset instance, preset ID, or TS module path
  readonly model?: ModelOverride; // Optional model ID and model options override (e.g. reasoning/effort)
}

interface TeamModelInfo {
  readonly id: string;
  readonly name: string;
  readonly providerId?: string;
}

interface TeamSessionStatus {
  readonly id: SessionId;
  readonly name: string;
  readonly preset?: string;
  readonly isRunning: boolean;
  readonly error?: string;
}

interface TeamMessage {
  readonly from: string;
  readonly data: unknown;
}

interface TeamSession {
  readonly id: SessionId;
  readonly name: string;
  send(data: unknown): Promise<void>; // Delivers via unified steer semantics
  wait(timeoutMs?: number): Promise<TeamMessage | null>; // Awaits the next explicit send from this session
  btw(question: string): Promise<string>; // Zero-tool read-only fork side-question
  abort(reason?: string): Promise<void>; // Forcefully aborts current execution
  status(): Promise<TeamSessionStatus>;
}

class AgentTeamService {
  readonly teamRootId: SessionId;
  readonly sessionName: string;
  readonly events: readonly TeamEvent[];
  spawn(options?: SpawnSessionOptions, signal?: AbortSignal): Promise<TeamSession>;
  get(target: string, signal?: AbortSignal): TeamSession | undefined;
  sessions(): readonly TeamSessionStatus[];
  models(): readonly TeamModelInfo[];
  send(to: string | readonly string[], data: unknown): Promise<void>;
  wait(options?: { readonly from?: string | readonly string[]; readonly timeoutMs?: number }, signal?: AbortSignal): Promise<TeamMessage | null>;
  btw(target: string, question: string, signal?: AbortSignal): Promise<string>;
  abort(target: string | readonly string[], reason?: string): Promise<void>;
}

// @harness/agent-team/types
class AgentTeamOrigin extends SessionOrigin {
  readonly name: string;
  readonly teamRootId: SessionId;
}

// @harness/agent-team/setups
const useAgentTeamServices: () => void;

// @harness/agent-team/ptc
const useAgentTeamNamespace: () => void; // Registers the AgentTeam PtcNamespace via @harness/ptc-namespaces
```
