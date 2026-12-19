import { inject } from "@harness/di";
import { SessionManager } from "@harness/session-manager";
import { SyncedArrayHost } from "@harness/state-sync";
import type { ArchivedSessionRecord } from "./types.ts";

export class SessionArchiveService {
  readonly host = new SyncedArrayHost<ArchivedSessionRecord>([], {
    getId: (entry) => entry.id,
  });

  private readonly manager = inject(SessionManager);
  private refreshing: Promise<void> | undefined;
  private needsRefresh = false;

  refresh(): Promise<void> {
    if (this.refreshing) {
      this.needsRefresh = true;
      return this.refreshing;
    }
    this.refreshing = (async () => {
      do {
        this.needsRefresh = false;
        const entries = await this.manager.loadArchived();
        this.host.items.splice(0, this.host.items.length, ...entries);
      } while (this.needsRefresh);
    })().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  archive(id: string): void {
    this.manager.archive(id);
  }

  unarchive(id: string): Promise<void> {
    return this.manager.unarchive(id);
  }

  remove(id: string): Promise<void> {
    return this.manager.remove(id);
  }
}
