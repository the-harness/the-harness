```ts
useDeepSeekProvider(options?: DeepSeekProviderOptions): void // 在 ProviderManager 下创建完整的 DeepSeek Provider 子 Scope（集成 Auth、LlmProvider、FileService、Web、TTS、ASR、OCR），随当前 EffectScope 释放；在 provider scope 独立注册 ModelCatalogService 并后台发现目录，默认每次完成后 60 秒再刷新，catalogRefreshIntervalMs <= 0 仅刷新一次

class DeepSeekLlmProvider extends LlmProvider implements WebSearchProvider {
  readonly options: DeepSeekLlmProviderOptions;
  override readonly models: readonly LlmModelInfo[]; // 仅发布目录与显式配置合并后具备完整元数据的模型
  constructor(options?: DeepSeekLlmProviderOptions); // 只读取 models 配置；目录读取与合并由 useDeepSeekProvider 装配
  override stream(request: LlmRequest): LlmStream; // 元数据不完整时请求失败；支持 Messages 协议、思考档位与 Files API 自动上传与降级
  webSearch(request: WebSearchRequest): Promise<readonly WebSearchResultItem[]>; // 调用 DeepSeek POST /v1/tools/search
}

class DeepSeekFileService extends FileService {
  readonly options: DeepSeekFileServiceOptions;
  constructor(options?: DeepSeekFileServiceOptions);
  invalidate(fileId: string): void;
  override upload(request: FileUploadRequest, waitOptions?: WaitReadyOptions): Promise<RemoteFileHandle>; // 支持 user_data / text_recognition / rich_layout_recognition、SHA-256 缓存复用与配额回收
  override get(fileId: string, signal?: AbortSignal): Promise<RemoteFileHandle>;
  override delete(fileId: string, signal?: AbortSignal): Promise<void>;
}

class DeepSeekWebService {
  readonly options: DeepSeekWebServiceOptions;
  constructor(options?: DeepSeekWebServiceOptions);
  search(request: DeepSeekSearchRequest): Promise<readonly DeepSeekSearchResultItem[]>; // 支持 POST /v1/tools/search 与 Messages web_search_20250305 双模式搜索
  fetch(url: string, signal?: AbortSignal): Promise<DeepSeekFetchResult>; // 调用 POST /v1/tools/fetch 获取页面 Markdown
}

class DeepSeekTtsService {
  readonly options: DeepSeekToolsOptions;
  constructor(options?: DeepSeekToolsOptions);
  synthesize(request: DeepSeekTtsRequest): Promise<ReadableStream<Uint8Array>>; // 调用 POST /v1/tools/tts 流式语音合成
}

class DeepSeekAsrService {
  readonly options: DeepSeekToolsOptions;
  constructor(options?: DeepSeekToolsOptions);
  transcribe(request: DeepSeekAsrRequest): Promise<DeepSeekAsrResult>; // 调用 POST /v1/tools/asr 语音转写
}

class DeepSeekOcrService {
  readonly options: DeepSeekToolsOptions;
  constructor(options?: DeepSeekToolsOptions);
  recognize(request: DeepSeekOcrRequest): Promise<DeepSeekOcrResult>; // 调用 POST /v1/tools/ocr 文档识别
}
```

```ts
interface DeepSeekModelConfig {
  readonly id: string;
  readonly name?: string;
  readonly reasoning?: boolean | readonly string[];
  readonly defaultReasoning?: boolean | string; // 显式默认开关或档位，字符串保留原值；不从能力列表推测默认值
  readonly supportsReasoningEffort?: boolean; // false 时只发送 thinking 开关，不发送 output_config.effort
  readonly inputModalities?: readonly Modality[];
  readonly outputModalities?: readonly Modality[];
  readonly contextWindow?: number;
  readonly maxTokens?: number; // 必须由目录或显式配置提供，不补造上限
  readonly systemPromptUpdate?: "in-history" | "leading-only";
  readonly toolUpdate?: "in-history" | "addition-only";
}
```

```ts
function toDeepSeekModelInfo(providerId: string, config: DeepSeekModelConfig): LlmModelInfo | undefined; // 完整配置才返回核心模型信息
function toDeepSeekModelConfigs(catalog: readonly unknown[], modelIds: readonly string[]): readonly DeepSeekModelConfig[]; // 只选择显式指定的模型 ID；各配置字段按需读取原始条目，校验和规则均在本包内
```

```ts
interface DeepSeekLlmProviderOptions {
  readonly baseUrl?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly models?: MaybeRefOrGetter<readonly DeepSeekModelConfig[]>; // 显式绑定模型及配置；缺省使用内置模型 ID，空数组表示不绑定模型
  readonly preferFilesApi?: boolean;
  readonly defaultReasoningEffort?: string; // 默认档位，不做别名映射；off 表示关闭 thinking
  readonly fetch?: typeof fetch;
}
```

```ts
interface DeepSeekProviderOptions {
  readonly id?: string;
  readonly baseUrl?: string; // 服务 API 根地址；目录默认在其路径后追加 /models，保留已有查询参数
  readonly catalogUrl?: string; // 可选的完整目录 URL，使用本 provider 的认证；路径和查询参数原样使用
  readonly apiKey?: string | (() => Promise<string | undefined> | string | undefined);
  readonly auth?: ServiceConstructor<AuthService> | Descriptor<AuthService>;
  readonly models?: MaybeRefOrGetter<readonly DeepSeekModelConfig[]>; // 显式绑定模型及配置；缺省使用内置模型 ID，空数组表示不绑定模型
  readonly catalogRefreshIntervalMs?: number;
  readonly preferFilesApi?: boolean;
  readonly defaultReasoningEffort?: string; // 同 DeepSeekLlmProviderOptions
  readonly fetch?: typeof fetch;
}
```
