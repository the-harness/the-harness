```ts
class VscodeLanguagesCompatService {
  createDiagnosticCollection(name?: string): DiagnosticCollection;
  supportedCodeActionKinds(uri: Uri): readonly string[]; // Declared action kinds from matching providers for an open document.
  getDiagnostics(resource?: Uri): readonly Diagnostic[] | readonly [Uri, readonly Diagnostic[]][];
  setTextDocumentLanguage(document: VscodeTextDocument, languageId: string): Promise<VscodeTextDocument>;
  match(selector: DocumentSelector, document: VscodeTextDocument): number;
  registerCompletionItemProvider(selector: DocumentSelector, provider: CompletionItemProvider, ...triggerCharacters: string[]): Disposable;
  registerHoverProvider(selector: DocumentSelector, provider: HoverProvider): Disposable;
  registerDefinitionProvider(selector: DocumentSelector, provider: DefinitionProvider): Disposable;
  registerDocumentFormattingEditProvider(selector: DocumentSelector, provider: DocumentFormattingEditProvider): Disposable;
  registerCodeActionsProvider(selector: DocumentSelector, provider: CodeActionProvider, metadata?: CodeActionProviderMetadata): Disposable;
}
```
