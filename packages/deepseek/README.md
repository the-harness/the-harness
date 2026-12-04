```ts
useDeepSeekProvider(options?: DeepSeekProviderOptions): void // 在 ModelProviderManager 下创建完整的 DeepSeek Provider 子 Scope（集成 Auth、LlmProvider、FileService、Web、TTS、ASR、OCR），随当前 EffectScope 释放

interface DeepSeekProviderOptions {
  readonly id?: string;
  readonly baseUrl?: string; // 服务 API 根地址；目录默认在其路径后追加 /models，保留已有查询参数
  readonly catalogUrl?: string; // 可选的完整目录 URL，使用本 provider 的认证；路径和查询参数原样使用
  readonly apiKey?: string | (() => Promise<string | undefined> | string | undefined);
  readonly auth?: ServiceConstructor<AuthService> | Descriptor<AuthService>;
  readonly models?: MaybeRefOrGetter<readonly DeepSeekModelConfig[]>; // 显式绑定模型及配置；缺省使用内置模型 ID，空数组表示不绑定模型
  readonly catalogRefreshIntervalMs?: number | false;
  readonly preferFilesApi?: boolean;
  readonly defaultReasoningEffort?: string; // 同 DeepSeekLlmProviderOptions
  readonly fetch?: typeof fetch;
}
```
