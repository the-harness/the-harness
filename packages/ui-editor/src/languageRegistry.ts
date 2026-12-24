import { inferLanguage } from "./language.ts";
import type { EditorDocument, LanguageResolver } from "./types.ts";

export class EditorLanguageRegistry {
  private readonly resolvers = new Set<LanguageResolver>();
  private readonly overrides = new WeakMap<EditorDocument, string>();


  constructor(private readonly getDocuments: () => Iterable<EditorDocument>) {
  }

  register(resolver: LanguageResolver): () => void {
    this.resolvers.add(resolver);
    this.refreshAll();
    return () => {
      this.resolvers.delete(resolver);
      this.refreshAll();
    };
  }

  refreshAll(): void {
    for (const doc of this.getDocuments()) {
      this.refreshDocument(doc);
    }
  }

  setOverride(document: EditorDocument, languageId: string): void {
    this.overrides.set(document, languageId);
    document.language = languageId;
  }

  refreshDocument(document: EditorDocument): void {
    document.language =
      this.overrides.get(document) ??
      this.resolve(document.displayPath, document.content.split(/\r?\n/, 1)[0]);
  }

  resolve(filePath: string, firstLine = ""): string {
    for (const resolver of this.resolvers) {
      const resolved = resolver(filePath, firstLine);
      if (resolved) return resolved;
    }
    return inferLanguage(filePath, firstLine);
  }
}
