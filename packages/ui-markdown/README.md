```ts
interface CodeMenuContext {
  readonly code: string;
  readonly language: string;
  readonly selection: string;
  readonly selectAll: () => void;
}

class MarkdownHighlighterService {
  readonly codeMenu: Menu<CodeMenuContext, "clipboard">; // Scoped menus for read-only code blocks.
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

function useMarkdownTag(tag: string, component: Component<any>): void; // Register a custom HTML tag and its Vue renderer within the active EffectScope

const MarkdownView: Component<{ text: string; streaming?: boolean }>;
const MarkdownCodeBlock: Component<{ code: string; lang?: string; complete?: boolean; framed?: boolean }>;
function handleSanitizedCopy(event: ClipboardEvent, root: HTMLElement | undefined): void; // Strip rendered UI controls from container selection while preserving body formatting
```
