import {
  clearKaTeXWorker,
  clearMermaidWorker,
  setKaTeXWorker,
  setMermaidWorker,
} from "markstream-vue";
import katexWorker from "markstream-vue/workers/katexRenderer.worker?worker&type=module";
import mermaidWorker from "markstream-vue/workers/mermaidParser.worker?worker&type=module";

let initialized = false;

/**
 * Registers background Web Workers for KaTeX and Mermaid rendering once per runtime.
 */
export function ensureMarkdownWorkers(): void {
  if (initialized || typeof Worker === "undefined") return;
  initialized = true;
  setKaTeXWorker(new katexWorker());
  setMermaidWorker(new mermaidWorker());
}

(import.meta as ImportMeta & { hot?: { dispose(cb: () => void): void } }).hot?.dispose(() => {
  clearKaTeXWorker();
  clearMermaidWorker();
  initialized = false;
});
