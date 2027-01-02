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
  spillText(toolName: string, callId: string, text: string): SpillRef; // writes oversized text to a temporary file
  formatSpill(toolName: string, callId: string, text: string): string;
  wrapResult(toolName: string, callId: string, content: string | readonly ContentBlock[]): string | readonly ContentBlock[]; // returns as-is within limit, or spills to disk and returns a notice
}
```
