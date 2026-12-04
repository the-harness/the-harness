```ts
class ExtensionContributions {
  readonly breakpointLanguages: ReadonlySet<string>;
  readonly snapshot: ExtensionContributionSnapshot;
  dispose(): void;
}
function createExtensionContributions(inputs: readonly ExtensionContributionInput[]): Promise<ExtensionContributions>;
function getContributedLanguageId(path: string, firstLine?: string): string | undefined;
function getContributedThemeName(): string | undefined;
function getContributedFileIconClass(name: string, isDirectory: boolean): string | undefined;
function queueContributionUpdate(update: () => Promise<void>): Promise<void>;
```
