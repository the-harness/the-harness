import type { FsService, FsWatchEvent } from "@harness/fs";
import { isAbortError, type OpenEditorDocument } from "./types.ts";

export interface EditorDocumentWatcherHost {
  readonly fs: FsService;
  isActive(): boolean;
  isCurrentDocument(doc: OpenEditorDocument, watchKey: string): boolean;
  onWatchEvent(doc: OpenEditorDocument, event: FsWatchEvent): void;
}

export class EditorDocumentWatcher {
  private readonly watches = new Map<number, { readonly key: string; readonly controller: AbortController }>();


  constructor(private readonly host: EditorDocumentWatcherHost) {
  }

  ensure(doc: OpenEditorDocument): void {
    if (!this.host.isActive() || !doc.capabilities.watch || doc.offline) {
      this.stop(doc.id);
      return;
    }
    const existing = this.watches.get(doc.id);
    if (existing && existing.key === doc.key) return;
    this.stop(doc.id);

    const watchKey = doc.key;
    const watchPath = doc.path;
    const controller = new AbortController();
    this.watches.set(doc.id, { key: watchKey, controller });

    void (async () => {
      try {
        for await (const event of this.host.fs.watch([{ path: watchPath, recursive: false }], controller.signal)) {
          if (controller.signal.aborted || !this.host.isActive()) break;
          if (!this.host.isCurrentDocument(doc, watchKey)) break;
          if (!this.eventAppliesTo(doc, event)) continue;
          this.host.onWatchEvent(doc, event);
        }
      } catch (error) {
        if (controller.signal.aborted || !this.host.isActive() || isAbortError(error)) return;
      } finally {
        if (this.watches.get(doc.id)?.controller === controller) {
          this.watches.delete(doc.id);
        }
      }
    })();
  }

  stop(docId: number): void {
    const existing = this.watches.get(docId);
    if (!existing) return;
    this.watches.delete(docId);
    existing.controller.abort();
  }

  stopAll(): void {
    for (const entry of this.watches.values()) {
      entry.controller.abort();
    }
    this.watches.clear();
  }

  private eventAppliesTo(doc: OpenEditorDocument, event: FsWatchEvent): boolean {
    if (event.path.equals(doc.path)) return true;
    if ((event.type === "reset" || event.type === "overflow") && doc.path.isWithin(event.path)) {
      return true;
    }
    return false;
  }
}
