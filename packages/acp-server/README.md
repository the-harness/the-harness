# @harness/acp-server

```ts
export interface AcpServerOptions {
  readonly agentInfo?: Implementation;
  readonly defaultPresetId?: AgentPresetId;
  readonly defaultModelId?: ModelId;
  readonly sessionListPageSize?: number;
}

export class AcpServer {
  constructor(rootScope: Scope, options?: AcpServerOptions);
  initialize(params: InitializeRequest): InitializeResponse;
  newSession(params: NewSessionRequest, client: AgentContext): Promise<NewSessionResponse>;
  loadSession(params: LoadSessionRequest, client: AgentContext): Promise<LoadSessionResponse>;
  resumeSession(params: ResumeSessionRequest, client: AgentContext): Promise<ResumeSessionResponse>;
  listSessions(params: ListSessionsRequest): ListSessionsResponse;
  closeSession(params: { readonly sessionId: SessionId }): Promise<Record<string, never>>;
  deleteSession(params: { readonly sessionId: SessionId }): Promise<Record<string, never>>;
  setMode(params: SetSessionModeRequest, client: AgentContext): Promise<SetSessionModeResponse>;
  setConfigOption(params: SetSessionConfigOptionRequest, client: AgentContext): Promise<SetSessionConfigOptionResponse>;
  prompt(params: PromptRequest, client: AgentContext): Promise<PromptResponse>;
  cancel(params: { readonly sessionId: SessionId }): void;
  dispose(): void;
}

export function createAcpApp(
  rootScope: Scope,
  options?: AcpServerOptions,
): { readonly app: AgentApp; readonly server: AcpServer };

export function serveAcpStream(
  rootScope: Scope,
  stream: Stream,
  options?: AcpServerOptions,
): RunningAcpConnection;

export function serveAcpStdio(
  rootScope: Scope,
  options?: ServeAcpOptions,
): RunningAcpConnection;
```
