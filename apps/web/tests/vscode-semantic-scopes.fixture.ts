import "./vscode-builtin-contributions.fixture.ts";
import * as monaco from "monaco-editor";
import { shallowRef } from "vue";
import type { ServiceIdentifier } from "@harness/di";
import { runInInjectionContext } from "../../../packages/di/src/instantiation.ts";
import { VscodeLanguagesCompatService } from "@harness/vscode-languages-compat";
import { VscodeWorkspaceCompatService } from "@harness/vscode-workspace-compat";
import {
  createExtensionContributions,
  type ExtensionContributionSnapshot,
} from "@harness/vscode-contributions";

export async function renderSemanticScopes(snapshots: ExtensionContributionSnapshot[]) {
  const contributions = await createExtensionContributions(snapshots, { theme: "scope-fixture" });
  const languages = runInInjectionContext(
    {
      get<T>(id: ServiceIdentifier<T>): T {
        if (id === VscodeWorkspaceCompatService) return { textDocuments: shallowRef([]) } as T;
        throw new Error("Unexpected semantic fixture dependency");
      },
    },
    () => new VscodeLanguagesCompatService(),
  );
  const host = document.createElement("div");
  host.style.cssText = "width:700px;height:180px";
  document.body.appendChild(host);
  const editor = monaco.editor.create(host, {
    value: "",
    language: "plaintext",
    "semanticHighlighting.enabled": true,
    minimap: { enabled: false },
    occurrencesHighlight: "off",
    selectionHighlight: false,
  });
  const words = ["alpha", "beta", "gamma", "delta", "echo", "foxtrot", "golf", "hotel"];
  const text = words.join(" ");
  const data = new Uint32Array(words.flatMap((word, index) => [
    0, index === 0 ? 0 : words[index - 1]!.length + 1, word.length,
    [0, 0, 1, 1, 2, 3, 1, 2][index]!, [1, 4, 0, 4, 0, 0, 2, 2][index]!,
  ]));
  const calls: string[] = [];
  const deltaCalls: { language: string; previousResultId: string }[] = [];
  const listeners = new Set<(event: void) => unknown>();
  let resultId = 0;
  const provider = languages.registerDocumentSemanticTokensProvider(
    ["javascript", "javascriptreact", "typescript", "typescriptreact", "plaintext"],
    {
      onDidChangeSemanticTokens(listener) {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
      provideDocumentSemanticTokens(document) {
        calls.push(document.languageId);
        return { resultId: String(++resultId), data };
      },
      provideDocumentSemanticTokensEdits(document, previousResultId) {
        deltaCalls.push({ language: document.languageId, previousResultId });
        return {
          resultId: String(++resultId),
          edits: [
            { start: 9, deleteCount: 1, data: [1] },
            { start: 4, deleteCount: 1, data: [5] },
          ],
        };
      },
    },
    { tokenTypes: ["property", "variable", "function", "namespace"], tokenModifiers: ["declaration", "defaultLibrary", "readonly"] },
  );
  const models: monaco.editor.ITextModel[] = [];
  const results: { language: string; colors: string[]; text: string[]; deltaColors?: string[] }[] = [];
  const readSpans = () => [...host.querySelectorAll<HTMLElement>(".view-line > span > span")].filter(
    (span) => span.textContent?.trim(),
  );
  const colors = () => readSpans().map((span) => getComputedStyle(span).color);
  try {
    for (const language of ["javascript", "javascriptreact", "typescript", "typescriptreact", "plaintext"]) {
      const model = monaco.editor.createModel(text, language);
      models.push(model);
      editor.setModel(model);
      const deadline = Date.now() + 10_000;
      while (!(model as any).tokenization.hasCompleteSemanticTokens()) {
        if (Date.now() > deadline) throw new Error(`No rendered semantic tokens for ${language}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      editor.render(true);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const result = {
        language,
        colors: colors(),
        text: readSpans().map((span) => span.textContent!),
        deltaColors: [] as string[],
      };
      const previousCalls = deltaCalls.length;
      for (const listener of listeners) listener();
      const deltaDeadline = Date.now() + 10_000;
      while (deltaCalls.length === previousCalls ||
        (language !== "plaintext" && colors()[0] === result.colors[0])) {
        if (Date.now() > deltaDeadline) throw new Error(`No rendered semantic delta for ${language}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      editor.render(true);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      result.deltaColors = colors();
      results.push(result);
    }
    provider.dispose();
    let rangeCalls = 0;
    const rangeProvider = languages.registerDocumentRangeSemanticTokensProvider("typescript", {
      provideDocumentRangeSemanticTokens() {
        rangeCalls++;
        return { data };
      },
    }, { tokenTypes: ["property", "variable", "function", "namespace"], tokenModifiers: ["declaration", "defaultLibrary", "readonly"] });
    try {
      const rangeModel = monaco.editor.createModel(text, "typescript");
      models.push(rangeModel);
      editor.setModel(rangeModel);
      const deadline = Date.now() + 10_000;
      while (!(rangeModel as any).tokenization.hasSomeSemanticTokens()) {
        if (Date.now() > deadline) throw new Error("No rendered range semantic tokens");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      editor.render(true);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      return { results, calls, deltaCalls, rangeCalls, rangeColors: colors(), issues: contributions.issues };
    } finally {
      rangeProvider.dispose();
    }
  } finally {
    provider.dispose();
    editor.dispose();
    models.forEach((model) => model.dispose());
    host.remove();
    contributions.dispose();
  }
}

export async function observeSemanticThemeChanges(snapshots: ExtensionContributionSnapshot[]) {
  const contributions = await createExtensionContributions(snapshots, { theme: "theme-a" });
  const languages = runInInjectionContext({
    get<T>(id: ServiceIdentifier<T>): T {
      if (id === VscodeWorkspaceCompatService) return { textDocuments: shallowRef([]) } as T;
      throw new Error("Unexpected semantic theme fixture dependency");
    },
  }, () => new VscodeLanguagesCompatService());
  const host = document.createElement("div");
  host.style.cssText = "width:700px;height:180px";
  document.body.append(host);
  const model = monaco.editor.createModel("alpha beta", "typescript");
  const editor = monaco.editor.create(host, {
    model,
    "semanticHighlighting.enabled": true,
    minimap: { enabled: false },
  });
  let calls = 0;
  const provider = languages.registerDocumentSemanticTokensProvider("typescript", {
    provideDocumentSemanticTokens() {
      calls++;
      return { data: [0, 0, 5, 0, 0, 0, 6, 4, 0, 1] };
    },
  }, { tokenTypes: ["property"], tokenModifiers: ["readonly"] });
  const observe = async () => {
    const deadline = Date.now() + 10_000;
    while (!(model as any).tokenization.hasCompleteSemanticTokens()) {
      if (Date.now() > deadline) throw new Error("No semantic tokens after theme change");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    editor.render(true);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    return {
      modelId: editor.getModel()!.id,
      calls,
      colors: [...host.querySelectorAll<HTMLElement>(".view-line > span > span")]
        .filter((span) => span.textContent?.trim())
        .map((span) => getComputedStyle(span).color),
    };
  };
  try {
    const initial = await observe();
    contributions.setTheme("theme-b");
    const readonlyOnly = await observe();
    contributions.setTheme("theme-a");
    const restored = await observe();
    return { initial, readonlyOnly, restored, issues: contributions.issues };
  } finally {
    provider.dispose();
    editor.dispose();
    model.dispose();
    host.remove();
    contributions.dispose();
  }
}
