```ts
class AcpSessionRuntime {
  constructor(options: AcpSessionRuntimeOptions);
  prompt(userText: string, signal?: AbortSignal): Promise<void>;
  cancel(): Promise<void>;
  setMode(modeId: string): Promise<void>;
  setConfigOption(configId: string, value: string): Promise<void>;
  dispose(): Promise<void>;
}
```
