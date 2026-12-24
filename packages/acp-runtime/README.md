```ts
class AcpSessionRuntime {
  constructor(options: AcpRuntimeOptions);
  prompt(userText: string, signal?: AbortSignal): Promise<void>;
  cancel(): Promise<void>;
  setMode(modeId: string): Promise<void>;
  setConfigOption(configId: string, value: string): Promise<void>;
  dispose(): Promise<void>;
}

function filterMcpServersByCapabilities(servers: readonly McpServer[], capabilities?: McpCapabilities): McpServer[];
```
