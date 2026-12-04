import { randomUUID } from "node:crypto";

export interface NotebookPreviewSnapshot {
  cells: {
    kind: number;
    language: string;
    source: string;
    metadata?: Record<string, unknown>;
    outputs: {
      id: string;
      metadata?: Record<string, unknown>;
      items: { mime: string; data: string }[];
    }[];
  }[];
}

export interface NotebookPreviewRenderer {
  id: string;
  entrypoint: string;
  mimeTypes: string[];
  extends?: string;
}

export function notebookPreviewHtml(
  notebook: NotebookPreviewSnapshot,
  renderers: NotebookPreviewRenderer[],
  cspSource: string,
  trusted: boolean,
): string {
  const nonce = randomUUID();
  const json = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");
  return `<!DOCTYPE html><html><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' ${cspSource}; style-src 'unsafe-inline'; img-src data: blob: ${cspSource}; font-src ${cspSource};">
<style id="_defaultStyles">
:root { color-scheme: light dark; --notebook-cell-output-line-height: 1.5; --notebook-cell-output-font-family: monospace; --notebook-cell-output-font-size: 13px; --notebook-cell-output-max-height: 500px; --notebook-output-node-left-padding: 0px; --notebook-output-node-padding: 0px; }
body { margin: 0; padding: 20px; font: 13px/1.5 system-ui; }
.notebook-cell { border: 1px solid GrayText; border-radius: 5px; margin-bottom: 16px; overflow: hidden; }
.cell-heading { padding: 6px 12px; color: GrayText; border-bottom: 1px solid GrayText; }
.cell-markdown { padding: 12px; }
.cell-source { margin: 0; padding: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
.output { padding: 12px; border-top: 1px solid GrayText; overflow: auto; }
.output img, .output svg { max-width: 100%; }
#status { margin-bottom: 16px; }
</style></head><body><div id="status" role="status">Loading notebook outputs…</div><main id="container"></main>
<script type="module" nonce="${nonce}">
const api = acquireVsCodeApi();
const renderers = ${json(renderers)};
const instances = new Map();
const activated = new Map();
const rendererStates = new Map();
const controllers = new Set();
const container = document.getElementById('container');
const status = document.getElementById('status');
let revision = 0;
let closed = false;
const event = () => ({ dispose() {} });
async function getRenderer(id) {
  if (!instances.has(id)) {
    const contribution = renderers.find(renderer => renderer.id === id);
    if (!contribution) return undefined;
    instances.set(id, import(contribution.entrypoint).then(async module => {
      const renderer = await module.activate({
      workspace: { isTrusted: ${json(trusted)} },
      settings: { lineLimit: 1000, outputScrolling: true, outputWordWrap: true, linkifyFilePaths: false, minimalError: false },
      onDidChangeSettings: event,
      getState: () => rendererStates.get(id),
      setState: value => rendererStates.set(id, value),
      getRenderer,
      });
      activated.set(id, renderer);
      if (closed) renderer?.disposeOutputItem?.();
      return renderer;
    }));
  }
  return instances.get(id);
}
function disposeOutputs() {
  for (const controller of controllers) controller.abort();
  controllers.clear();
  for (const renderer of activated.values()) renderer?.disposeOutputItem?.();
}
function dispose() {
  if (closed) return;
  closed = true;
  revision++;
  disposeOutputs();
}
window.addEventListener('pagehide', dispose, { once: true });
async function render(notebook) {
  const current = ++revision;
  disposeOutputs();
  if (closed || current !== revision) return;
  container.replaceChildren();
  for (const contribution of renderers) {
    if (contribution.extends && renderers.some(renderer => renderer.id === contribution.extends)) {
      await getRenderer(contribution.id);
      if (closed || current !== revision) return;
    }
  }
  let rendered = 0, unsupported = 0;
  for (const [index, cell] of notebook.cells.entries()) {
    const section = document.createElement('section');
    section.className = 'notebook-cell';
    section.dataset.cellIndex = String(index);
    const heading = document.createElement('div');
    heading.className = 'cell-heading';
    heading.textContent = (cell.kind === 1 ? 'Markdown' : 'Code') + ' · ' + cell.language;
    const source = document.createElement('pre');
    source.className = 'cell-source';
    source.textContent = cell.source;
    section.append(heading, source);
    const markdown = cell.kind === 1 && renderers.find(renderer => renderer.mimeTypes.includes('text/markdown'));
    if (markdown) {
      const target = document.createElement('div');
      target.className = 'cell-markdown';
      source.replaceWith(target);
      const renderer = await getRenderer(markdown.id);
      if (closed || current !== revision) return;
      const bytes = new TextEncoder().encode(cell.source);
      const controller = new AbortController();
      controllers.add(controller);
      await renderer.renderOutputItem({
        id: 'markdown-' + index, mime: 'text/markdown', metadata: cell.metadata,
        data: () => bytes, text: () => cell.source,
        json: () => JSON.parse(cell.source),
        blob: () => new Blob([bytes], { type: 'text/markdown' }),
      }, target, controller.signal);
      if (closed || current !== revision) return;
    }
    const outputs = document.createElement('div');
    outputs.className = 'cell-outputs';
    section.append(outputs);
    container.append(section);
    for (const output of cell.outputs) {
      const wrapper = document.createElement('div');
      wrapper.className = 'output_container';
      const target = document.createElement('div');
      target.className = 'output';
      target.dataset.outputId = output.id;
      wrapper.append(target);
      outputs.append(wrapper);
      const candidates = [...output.items].sort((a, b) => Number(a.mime === 'text/plain') - Number(b.mime === 'text/plain'));
      const item = candidates.find(item => item.mime !== 'application/javascript' && renderers.some(renderer => renderer.mimeTypes.includes(item.mime)));
      const contribution = item && renderers.find(renderer => renderer.mimeTypes.includes(item.mime));
      if (!item || !contribution) {
        target.textContent = 'No renderer for: ' + output.items.map(item => item.mime).join(', ');
        unsupported++;
        continue;
      }
      const renderer = await getRenderer(contribution.id);
      if (closed || current !== revision) return;
      const bytes = Uint8Array.from(atob(item.data), char => char.charCodeAt(0));
      const controller = new AbortController();
      controllers.add(controller);
      target.dataset.renderer = contribution.id;
      target.dataset.mime = item.mime;
      await renderer.renderOutputItem({
        id: output.id,
        mime: item.mime,
        metadata: output.metadata,
        data: () => bytes,
        text: () => new TextDecoder().decode(bytes),
        json: () => JSON.parse(new TextDecoder().decode(bytes)),
        blob: () => new Blob([bytes], { type: item.mime }),
      }, target, controller.signal);
      if (closed || current !== revision) return;
      rendered++;
    }
  }
  status.textContent = 'Read-only notebook · ' + notebook.cells.length + ' cells · ' + rendered + ' outputs' + (unsupported ? ' · ' + unsupported + ' unsupported' : '');
  api.postMessage({ type: 'notebook.rendered', rendered, unsupported });
}
const report = error => {
  status.textContent = 'Notebook renderer failed: ' + (error.message || error);
  api.postMessage({ type: 'notebook.error', message: String(error.message || error) });
};
window.addEventListener('message', event => {
  if (event.data?.type === 'notebook.update') void render(event.data.notebook).catch(report);
});
void render(${json(notebook)}).catch(report);
</script></body></html>`;
}
