# @harness/harness-ssh

```ts
export interface SshBootstrapContext {
  readonly host: string;
  readonly port?: number;
  readonly identityFile?: string;
  readonly expectedVersion?: string;
  readonly remoteCommand: string;
  execRemote(command: string): Promise<{ readonly stdout: string; readonly stderr: string }>;
}

export interface SshAutoBootConfig {
  readonly version: string;
  readonly bundleDir: string;
  readonly files: readonly string[];
  readonly entry?: string;
  readonly installCommand?: string;
}

export interface SshPromptRequest {
  readonly harnessId: string;
  readonly host: string;
  readonly prompt: string;
  readonly kind: "password" | "host-key";
}

export interface SshConfigHost {
  readonly alias: string;
  readonly hostName?: string;
  readonly user?: string;
  readonly port?: number;
  readonly identityFile?: string;
}

export interface SshHarnessOptions {
  readonly meta: HarnessMetadata;
  readonly host: string;
  readonly port?: number;
  readonly identityFile?: string;
  readonly sshOptions?: readonly string[];
  readonly remoteCommand?: string;
  readonly expectedVersion?: string;
  readonly bootstrap?: (context: SshBootstrapContext) => Promise<void>;
  readonly resolveBoot?: () => Promise<SshAutoBootConfig>;
  readonly onPrompt?: (request: SshPromptRequest) => Promise<string | undefined>;
  readonly reverseServerTransport?: RootServerTransport;
  readonly verifyConnection?: (client: TransportClient) => Promise<void>;
}

export interface UseSshHarnessesOptions {
  readonly resolveBoot?: () => Promise<SshAutoBootConfig>;
  readonly createReverseTransport?: (harnessId: string) => RootServerTransport | undefined;
}

export const HARNESS_IDENTITY_MISMATCH: "HARNESS_IDENTITY_MISMATCH";

export class DuplicateHarnessIdentityError extends Error {
  readonly harnessId: string;
}

export class SshHarnessService {
  readonly meta: HarnessMetadata;
  constructor(options: SshHarnessOptions);
  resolveRuntime(): Promise<TransportClient>;
  onDisconnect(listener: (error?: string) => void): () => void;
  toRegistration(): HarnessRegistration;
  dispose(): void;
}

export class SshHarnessesService {
  mount(registry: HarnessRegistry, options?: UseSshHarnessesOptions): void;
  add(input: AddSshHarnessInput): Promise<{ harnessId: string }>; // Probes remote HarnessId, rejects duplicates, persists and mounts verified entry
  remove(harnessId: string): void;
  respondPrompt(id: string, value: string | undefined): void;
  addPromptListener(listener: (prompt: SshPrompt) => void): () => void;
  streamPrompts(signal?: AbortSignal): AsyncGenerator<SshPrompt>;
}

// @harness/harness-ssh/setups
export function useSshHarnesses(
  registry: HarnessRegistry,
  options?: UseSshHarnessesOptions,
): void; // loads and persists SSH remote configs, registered via registry.use()
export function useSshHarnessStreamHandlers(): void; // registers SshHarnessStreamContract handlers
export function useSshHarnessRpcHandlers(): void; // registers SshHarnessRpcContract handlers

export function listSshConfigHosts(configPath?: string): Promise<readonly SshConfigHost[]>;
export function addSshConfigHost(entry: SshConfigHost, configPath?: string): Promise<void>;

// @harness/harness-ssh/contract
export const SshHarnessRpcContract: RpcContract<{
  add: RpcEndpoint<ZodType<AddSshHarnessInput>, ZodType<{ harnessId: string }>>;
  remove: RpcEndpoint<ZodType<{ harnessId: string }>, ZodVoid>;
  listConfigHosts: RpcEndpoint<ZodVoid, ZodType<SshConfigHost[]>>;
  addConfigHost: RpcEndpoint<ZodType<SshConfigHost>, ZodVoid>;
  respondPrompt: RpcEndpoint<ZodType<{ id: string; value?: string }>, ZodVoid>;
}>;

export const SshHarnessStreamContract: StreamContract<{
  prompts: StreamChannel<ZodVoid, ZodType<SshPrompt>>;
}>;

// @harness/harness-ssh/workbench
export function useSshGatewayRemover(): void; // registers SSH harness removal handler
export function useSshPromptListener(): void; // listens to SSH auth/host-key interactive prompt stream
export function useSshHarnessesSettingsSection(): void; // registers Harnesses settings panel
export function useAddRemoteWorkspaceCommand(): void; // registers add-remote-workspace command
export function useSessionsPanelAddRemoteAction(): void; // contributes add-remote-workspace action to Sessions panel
```
