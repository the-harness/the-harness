```ts
class MarkdownHighlighterService {
  readonly ready: ComputedRef<boolean>;
  readonly codeBlockWordWrap: Ref<boolean>; // Persistent code block word-wrap toggle; enabled by default
  readonly codeBlockLineNumbers: Ref<boolean>; // Persistent code block line-numbers toggle; enabled by default
  ensureLoaded(): Promise<void>;
  getLoadedHighlighter(): HighlighterGeneric<any, any> | undefined;
}

class StreamingHighlightSession {
  constructor(service: MarkdownHighlighterService);
  highlight(code: string, lang: string, complete: boolean): readonly HighlightLine[];
}

const MarkdownView: Component<{ text: string; streaming?: boolean }>;
const MarkdownCodeBlock: Component<{ code: string; lang?: string; complete?: boolean; framed?: boolean }>;
function handleSanitizedCopy(event: ClipboardEvent, root: HTMLElement | undefined): void; // Strip rendered UI controls from container selection while preserving body formatting
```
