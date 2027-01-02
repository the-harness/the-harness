import { createApp, effectScope, h, ref, watchEffect } from "vue";
import { Scope } from "@harness/di";
import { scopeKey } from "@harness/ui-di";
import { UiStorageService } from "@harness/ui-storage";
import { UiThemeService } from "@harness/ui-theme";
import { VscodeConfigService } from "@harness/vscode-config";
import * as monaco from "monaco-editor";
import { ClientContributions } from "../../../packages/vscode-ext-host/src/client-contributions.ts";
import ExtensionAppearanceSettings from "../../../packages/vscode-ext-host/src/components/ExtensionAppearanceSettings.vue";
import "../src/style.css";
import "virtual:uno.css";

export async function defaultTokenColor(): Promise<string> {
  const language = "theme-default-keyword";
  monaco.languages.register({ id: language });
  const tokenizer = monaco.languages.setMonarchTokensProvider(language, {
    tokenizer: { root: [[/keyword/, "keyword"]] },
  });
  const preview = document.createElement("div");
  preview.className = "monaco-editor";
  preview.style.cssText = "position:fixed;left:-10000px";
  document.body.append(preview);
  try {
    preview.innerHTML = await monaco.editor.colorize("keyword", language, {});
    return getComputedStyle(preview.querySelector('[class^="mtk"]')!).color;
  } finally {
    preview.remove();
    tokenizer.dispose();
  }
}

export async function mount(official: boolean, initialTheme?: string) {
  const selected = ref<string | undefined>(initialTheme);
  const services = Scope.createRoot();
  services.provideAll([UiStorageService, UiThemeService]);
  await services.ready();
  const theme = services.get(UiThemeService);
  const config = {
    get: (key: string) => key === "workbench.colorTheme" ? selected.value : undefined,
    set: (_key: string, value: string | undefined) => { selected.value = value; },
    useDefaults() {},
  };
  const themes = official ? [
    { id: "Dark 2026", uiTheme: "vs-dark", background: "#121314" },
    { id: "Light 2026", uiTheme: "vs", background: "#ffffff" },
    { id: "Dark+", uiTheme: "vs-dark", background: "#1e1e1e" },
    { id: "Light+", uiTheme: "vs", background: "#ffffff" },
  ] : [{ id: "Custom Contrast", uiTheme: "hc-black", background: "#402440" }];
  const scope = effectScope();
  const client = scope.run(() => {
    watchEffect(() => { document.documentElement.dataset.theme = theme.theme.value; });
    return new ClientContributions(config as never, theme, { notify() {} } as never, async () => [{
      id: "test.default-theme", contributes: { themes: themes.map(({ id, uiTheme }, index) => ({ id, label: id, uiTheme, path: `${index}.json` })) },
      resources: Object.fromEntries(themes.map(({ background }, index) => [`${index}.json`, {
        contents: JSON.stringify({ colors: { "editor.background": background } }), encoding: "utf8", mimeType: "application/json",
      }])), errors: [],
    }]);
  })!;
  const themeBeforeRefresh = theme.theme.value;
  await client.refresh();
  const app = createApp({ render: () => h("main", { style: "padding:24px;display:grid;gap:20px;width:360px" }, [
    h("h1", { style: "font-size:18px" }, "Workbench appearance"),
    h(ExtensionAppearanceSettings),
    h("input", { "aria-label": "Draft", value: "Keep the selected theme consistent", style: "width:100%;padding:6px" }),
  ]) });
  app.provide(scopeKey, { get(id: unknown) { if (id === VscodeConfigService) return config; throw new Error(String(id)); } } as never);
  app.mount("#app");
  return { themeBeforeRefresh };
}
