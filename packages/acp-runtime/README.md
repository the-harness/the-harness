```ts
class AcpSessionRuntime {
  constructor(options: AcpRuntimeOptions);
  readonly cwd: string; // working directory the agent process runs in
  prompt(userText: string, signal?: AbortSignal): Promise<void>;
  cancel(): Promise<void>;
  setMode(modeId: string): Promise<void>;
  setConfigOption(configId: string, value: string): Promise<void>;
  dispose(): Promise<void>;
}

function filterMcpServersByCapabilities(servers: readonly McpServer[], capabilities?: McpCapabilities): McpServer[];
```
