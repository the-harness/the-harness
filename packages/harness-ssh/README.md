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
}

export interface UseSshHarnessesOptions {
  readonly resolveBoot?: () => Promise<SshAutoBootConfig>;
  readonly createReverseTransport?: (harnessId: string) => RootServerTransport | undefined;
}

export class SshHarnessService {
  readonly meta: HarnessMetadata;
  constructor(options: SshHarnessOptions);
  resolveRuntime(): Promise<RootServerTransport>;
  toRegistration(): HarnessRegistration;
  dispose(): void;
}

export function useSshHarnesses(
  registry: HarnessRegistry,
  options?: UseSshHarnessesOptions,
): void; // 加载并持久化 SSH 远端配置，通过 registry.use() 注册并挂载 SshHarnessRpcContract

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

// @harness/harness-ssh/ui
export function useSshHarnessWorkbench(): void;
```
