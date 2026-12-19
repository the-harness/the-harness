```ts
class ExtensionContributions {
  readonly breakpointLanguages: ReadonlySet<string>;
  readonly snapshot: ExtensionContributionSnapshot;
  setTheme(id: string): void; // Activate specified extension theme
  setDefaultTheme(kind: "dark" | "light"): void; // Select built-in 2026 color scheme; falls back to base scheme if theme assets are missing
  dispose(): void;
}
function createExtensionContributions(inputs: readonly ExtensionContributionInput[]): Promise<ExtensionContributions>;
function getContributedLanguageId(path: string, firstLine?: string): string | undefined;
function getContributedThemeName(): string | undefined;
function getContributedFileIconClass(name: string, isDirectory: boolean): string | undefined;
function queueContributionUpdate(update: () => Promise<void>): Promise<void>;
// @harness/vscode-contributions/codicon-aliases
const vscodeCodiconAliases: Readonly<Record<string, { readonly parent: string }>>; // Official VS Code codicon and workbench icon aliases omitted by @iconify-json/codicon
```
