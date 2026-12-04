```ts
const DEFAULT_MAX_INLINE_TOKENS = 4096;

interface SpillRef {
  readonly path: string;
  readonly tokens: number;
  readonly bytes: number;
  readonly lines: number;
}

class DshSpillService {
  readonly sessionId: string;
  readonly maxInlineTokens: number;
  constructor(maxInlineTokens?: number);
  spillText(toolName: string, callId: string, text: string): SpillRef; // 将超长文本写入临时文件
  formatSpill(toolName: string, callId: string, text: string): string;
  wrapResult(toolName: string, callId: string, content: string | readonly ContentBlock[]): string | readonly ContentBlock[]; // 未超限原样返回，超限落盘并返回提示
}
```
