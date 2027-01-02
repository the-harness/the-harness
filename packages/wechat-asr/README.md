```ts
type WechatAsrBackend = "auto" | "mlx" | "cuda" | "openvino" | "cpu";
type WechatAsrOpenVinoDevice = "CPU" | "GPU" | "NPU";

interface WechatAsrOptions {
  readonly modelDir?: string;
  readonly binaryPath?: string;
  readonly backend?: WechatAsrBackend;
  readonly ovDevice?: WechatAsrOpenVinoDevice;
  readonly threads?: number;
  readonly blk?: number;
  readonly batch?: number;
}

class WechatAsrProvider implements AsrProvider {
  readonly id = "wechat-asr";
  readonly label = "WeChat ASR (Local)";
  constructor(options?: WechatAsrOptions);
  transcribe(request: AsrTranscribeRequest): Promise<AsrTranscribeResult>;
  createStream(options?: AsrStreamOptions): AsrStreamSession;
  dispose(): void;
}

const useWechatAsrProvider: (options?: WechatAsrOptions) => void; // @harness/wechat-asr/setups: registers WechatAsrProvider with AsrService
```
