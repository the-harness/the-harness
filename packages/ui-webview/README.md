```ts
interface WebviewState {
  readonly id: string;
  readonly viewType: string;
  title: string;
  html: string;
  enableScripts?: boolean; // Controls script execution and acquireVsCodeApi injection in isolated iframe
  state?: unknown; // Persistent per-panel state for webview setState/getState
  readonly outbox: unknown[];
}

class UiWebviewService {
  readonly panels: Map<string, WebviewState>;
  create(id: string, viewType: string, title: string): WebviewState;
  setHtml(id: string, html: string): void;
  postMessage(id: string, message: unknown): void;
  dispose(id: string): void;
  onMessage(listener: (id: string, message: unknown) => void): () => void;
  emitMessage(id: string, message: unknown): void;
}
```
