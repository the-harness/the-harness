```ts
class MarkdownHighlighterService {
  readonly ready: ComputedRef<boolean>;
  readonly codeBlockWordWrap: Ref<boolean>; // 持久化代码块自动换行开关，默认开启
  readonly codeBlockLineNumbers: Ref<boolean>; // 持久化代码块行号开关，默认开启
  ensureLoaded(): Promise<void>;
  getLoadedHighlighter(): HighlighterGeneric<any, any> | undefined;
}

class StreamingHighlightSession {
  constructor(service: MarkdownHighlighterService);
  highlight(code: string, lang: string, complete: boolean): readonly HighlightLine[];
}

const MarkdownView: Component<{ text: string; streaming?: boolean }>;
const MarkdownCodeBlock: Component<{ code: string; lang?: string; complete?: boolean; framed?: boolean }>;
```
