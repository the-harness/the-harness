import { brand } from "@harness/brand";
import { inject, onServiceInit, optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { SessionDigestStore } from "@harness/session-digest";
import {
  sessionCreatedAtField,
  sessionParentIdField,
  sessionUpdatedAtField,
  sessionWorkspaceIdField,
} from "@harness/session-digest/types";
import { SessionDraftService } from "@harness/session-draft";
import { SessionManager, type SessionId } from "@harness/session-manager";
import { sessionTitleField } from "@harness/session-title";
import { SqliteService } from "@harness/sqlite";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { sessionArchivesTable } from "./schema.ts";
import type { ArchiveCursor, ArchivePage, ArchivedSessionItem } from "./types.ts";

const DEFAULT_WORKSPACE_ID = brand<WorkspaceId>("default");
const DEFAULT_TITLE = "New conversation";

interface Row {
  readonly session_id: string;
  readonly archived_at: number;
}

export interface SessionArchiveServiceHooks {
  readonly archive: HookSlot<SessionId>;
  readonly unarchive: HookSlot<SessionId>;
}

export interface ListArchivedOptions {
  readonly cursor?: ArchiveCursor;
  readonly limit?: number;
  readonly query?: string;
  readonly canRead?: (id: SessionId) => boolean;
}

export class SessionArchiveService {
  readonly hooks: SessionArchiveServiceHooks = {
    archive: new HookSlot(),
    unarchive: new HookSlot(),
  };

  private readonly sqlite = inject(SqliteService);
  private readonly manager = inject(SessionManager);
  private readonly digests = optionalInject(SessionDigestStore);
  private readonly drafts = optionalInject(SessionDraftService);

  constructor() {
    onServiceInit(async () => {
      await this.sqlite.ensureTable(sessionArchivesTable);
    });
  }

  async isArchived(id: SessionId): Promise<boolean> {
    const rows = await this.sqlite.read<{ readonly session_id: string }>(
      "SELECT session_id FROM session_archives WHERE session_id = ? LIMIT 1",
      id,
    );
    return rows.length > 0;
  }

  archive(id: SessionId): void {
    if (this.drafts?.isDraft(id)) {
      this.manager.remove(id);
      return;
    }
    const at = Date.now();
    this.sqlite.write(
      `INSERT INTO session_archives (session_id, archived_at) VALUES (?, ?)
       ON CONFLICT(session_id) DO UPDATE SET archived_at = excluded.archived_at`,
      id,
      at,
    );
    this.hooks.archive.run(id);
  }

  unarchive(id: SessionId): void {
    this.sqlite.write("DELETE FROM session_archives WHERE session_id = ?", id);
    this.hooks.unarchive.run(id);
  }

  delete(id: SessionId): void {
    this.sqlite.write("DELETE FROM session_archives WHERE session_id = ?", id);
  }

  async list(options: ListArchivedOptions = {}): Promise<ArchivePage> {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const query = options.query?.trim().toLowerCase() || undefined;
    const canRead = options.canRead;
    const batchSize = Math.max(limit * 2, 50);

    const items: ArchivedSessionItem[] = [];
    let cursor = options.cursor;
    let hasMore = false;

    while (items.length <= limit) {
      const rows = cursor
        ? await this.sqlite.read<Row>(
            `SELECT session_id, archived_at FROM session_archives
             WHERE archived_at < ? OR (archived_at = ? AND session_id < ?)
             ORDER BY archived_at DESC, session_id DESC
             LIMIT ?`,
            cursor.archivedAt,
            cursor.archivedAt,
            cursor.id,
            batchSize,
          )
        : await this.sqlite.read<Row>(
            `SELECT session_id, archived_at FROM session_archives
             ORDER BY archived_at DESC, session_id DESC
             LIMIT ?`,
            batchSize,
          );

      if (rows.length === 0) break;

      const ids = rows.map((row) => brand<SessionId>(row.session_id));
      const preCached = new Set(
        ids.filter((id) => this.digests?.digests.has(id)),
      );
      const loadedDigests = this.digests ? await this.digests.loadMany(ids) : undefined;

      for (const row of rows) {
        const id = brand<SessionId>(row.session_id);
        cursor = { archivedAt: row.archived_at, id };
        if (canRead && !canRead(id)) continue;

        const digest = loadedDigests?.get(id);
        const workspaceId = digest?.get(sessionWorkspaceIdField) || DEFAULT_WORKSPACE_ID;
        const rawParentId = digest?.get(sessionParentIdField);
        const parentId =
          rawParentId !== undefined && (!canRead || canRead(rawParentId))
            ? rawParentId
            : undefined;
        const title = digest?.get(sessionTitleField) ?? DEFAULT_TITLE;
        const createdAt = digest?.get(sessionCreatedAtField) ?? 0;
        const updatedAt = digest?.get(sessionUpdatedAtField) ?? createdAt;

        if (query && !title.toLowerCase().includes(query) && !workspaceId.toLowerCase().includes(query)) {
          continue;
        }

        if (items.length < limit) {
          items.push({
            id,
            workspaceId,
            ...(parentId !== undefined ? { parentId } : {}),
            title,
            createdAt,
            updatedAt,
            archivedAt: row.archived_at,
          });
        } else {
          hasMore = true;
          break;
        }
      }

      if (this.digests) {
        for (const id of ids) {
          if (!preCached.has(id)) this.digests.evict(id);
        }
      }

      if (hasMore || rows.length < batchSize) break;
    }

    const last = items[items.length - 1];
    return {
      items,
      ...(hasMore && last ? { nextCursor: { archivedAt: last.archivedAt, id: last.id } } : {}),
      hasMore,
    };
  }
}
