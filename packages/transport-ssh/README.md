# @harness/transport-ssh

```ts
export interface SshAutoBootConfig {
  readonly version: string;
  readonly bundleDir: string;
  readonly files: readonly string[];
  readonly entry?: string;
  readonly remoteDir?: string;
}

export interface SshBootstrapContext {
  readonly host: string;
  readonly port?: number;
  readonly identityFile?: string;
  readonly expectedVersion?: string;
  readonly remoteCommand: string;
  execRemote(
    command: string,
    input?: Buffer | string,
  ): Promise<{ readonly stdout: string; readonly stderr: string }>;
}

export interface SshPromptRequest {
  readonly host: string;
  readonly prompt: string;
  readonly kind: SshPromptKind;
}

export interface SshTransportClientOptions {
  readonly host: string;
  readonly port?: number;
  readonly identityFile?: string;
  readonly sshOptions?: readonly string[];
  readonly remoteCommand?: string;
  readonly expectedVersion?: string;
  readonly bootstrap?: (context: SshBootstrapContext) => Promise<void>;
  readonly resolveBoot?: () => Promise<SshAutoBootConfig>;
  readonly onPrompt?: (request: SshPromptRequest) => Promise<string | undefined>;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly reverseServerTransport?: RootServerTransport;
}

export function buildSshArgs(options: SshTransportClientOptions, remoteCommand: string): string[];

export class SshTransportClient extends TransportClient {
  constructor(options: SshTransportClientOptions);
  connect(): Promise<void>;
  call(route: string, options?: TransportCallOptions): Promise<TransportPayload | void>;
  stream(route: string, options?: TransportCallOptions): AsyncIterable<string | Uint8Array>;
  onDisconnect(listener: (error?: string) => void): () => void;
  dispose(): void;
}
```
