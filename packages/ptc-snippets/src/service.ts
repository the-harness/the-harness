import { posix } from "node:path";
import { brand } from "@harness/brand";
import { CurrentScope, onServiceInit, optionalInject } from "@harness/di";
import {
  FsAlreadyExistsError,
  FsError,
  FsInvalidPathError,
  FsNotFoundError,
  type FsStat,
  type FsWriteOptions,
  type FsWriteResult,
} from "@harness/fs";
import { SessionDigestStore } from "@harness/session-digest";
import { sessionParentIdField } from "@harness/session-digest/types";
import type { SessionId } from "@harness/session-manager/types";
import {
  SessionStorageHost,
  SessionStorageService,
  type SessionStorageEntry,
} from "@harness/session-storage";
import { ref } from "reactivity";
import { z } from "zod";

const STORAGE_KEY = "ptc_snippets";

const SnippetRecordSchema = z.object({
  content: z.string(),
  mtimeMs: z.number(),
});

const SnippetMapSchema = z.record(z.string(), SnippetRecordSchema);
type SnippetSnapshot = z.infer<typeof SnippetMapSchema>;

export interface PtcSnippetEntry {
  readonly bytes: Uint8Array;
  readonly mtimeMs: number;
}

export interface PtcSnippetsServiceOptions {
  readonly id?: string;
}

export class PtcSnippetsService {
  readonly sessionId: SessionId;
  private readonly storage = optionalInject(SessionStorageService);
  private readonly storageHost = optionalInject(SessionStorageHost);
  private readonly digestStore = optionalInject(SessionDigestStore);
  private readonly files = new Map<string, PtcSnippetEntry>();
  private readonly dirs = new Set<string>();
  private readonly version = ref(0);
  private storageEntry?: SessionStorageEntry<SnippetSnapshot>;

  constructor(options: PtcSnippetsServiceOptions = {}) {
    const raw = options.id ?? optionalInject(CurrentScope)?.id ?? "default";
    this.sessionId = brand<SessionId>(raw.startsWith("session:") ? raw.slice(8) : raw);

    onServiceInit(async () => {
      if (!this.storage) return;
      this.storageEntry = this.storage.use(STORAGE_KEY, SnippetMapSchema);
      let snapshot = await this.storageEntry.get();
      if (snapshot === undefined && this.storageHost && this.digestStore) {
        const parentId = (await this.digestStore.load(this.sessionId))?.get(sessionParentIdField);
        if (parentId !== undefined) {
          snapshot = await this.storageHost.use(STORAGE_KEY, SnippetMapSchema).get(parentId);
          if (snapshot !== undefined) {
            this.storageEntry.set(snapshot);
          }
        }
      }
      if (snapshot !== undefined) {
        this.loadSnapshot(snapshot);
      }
    });
  }

  get versionNumber(): number {
    return this.version.value;
  }

  private loadSnapshot(snapshot: SnippetSnapshot): void {
    this.files.clear();
    this.dirs.clear();
    for (const [path, record] of Object.entries(snapshot)) {
      const bytes = new Uint8Array(Buffer.from(record.content, "base64"));
      this.files.set(path, { bytes, mtimeMs: record.mtimeMs });
      this.ensureParentDirs(path);
    }
    this.version.value++;
  }

  private persist(): void {
    this.version.value++;
    if (!this.storageEntry) return;
    const snapshot: Record<string, { content: string; mtimeMs: number }> = {};
    for (const [path, entry] of this.files) {
      snapshot[path] = {
        content: Buffer.from(entry.bytes).toString("base64"),
        mtimeMs: entry.mtimeMs,
      };
    }
    this.storageEntry.set(snapshot);
  }

  private ensureParentDirs(path: string): void {
    let dir = posix.dirname(path);
    while (dir && dir !== ".") {
      this.dirs.add(dir);
      dir = posix.dirname(dir);
    }
  }

  private hasChild(prefix: string): boolean {
    const dirPrefix = `${prefix}/`;
    for (const key of this.files.keys()) {
      if (key.startsWith(dirPrefix)) return true;
    }
    for (const dir of this.dirs) {
      if (dir === prefix || dir.startsWith(dirPrefix)) return true;
    }
    return false;
  }

  isDirectory(path: string): boolean {
    if (path === "") return true;
    if (this.files.has(path)) return false;
    return this.dirs.has(path) || this.hasChild(path);
  }

  stat(path: string): FsStat {
    if (path === "") {
      return { type: "directory", size: 0, mtimeMs: 0, writable: true };
    }
    const entry = this.files.get(path);
    if (entry !== undefined) {
      return {
        type: "file",
        size: entry.bytes.byteLength,
        mtimeMs: entry.mtimeMs,
        writable: true,
        version: String(entry.mtimeMs),
      };
    }
    if (this.isDirectory(path)) {
      return { type: "directory", size: 0, mtimeMs: 0, writable: true };
    }
    throw new FsError(FsNotFoundError.create(), `Snippet not found: snippet://${path}`);
  }

  read(path: string): PtcSnippetEntry {
    if (path === "" || this.isDirectory(path)) {
      throw new FsError(FsInvalidPathError.create(), `Cannot read directory: snippet://${path}`);
    }
    const entry = this.files.get(path);
    if (entry === undefined) {
      throw new FsError(FsNotFoundError.create(), `Snippet not found: snippet://${path}`);
    }
    return entry;
  }

  listDir(path: string): Array<{
    readonly name: string;
    readonly type: "file" | "directory";
    readonly size?: number;
    readonly mtimeMs?: number;
  }> {
    if (path !== "" && this.files.has(path)) {
      throw new FsError(FsInvalidPathError.create(), `Cannot read file as dir: snippet://${path}`);
    }
    if (path !== "" && !this.isDirectory(path)) {
      throw new FsError(FsNotFoundError.create(), `Directory not found: snippet://${path}`);
    }

    const prefix = path === "" ? "" : `${path}/`;
    const entries = new Map<
      string,
      { name: string; type: "file" | "directory"; size?: number; mtimeMs?: number }
    >();

    for (const [key, entry] of this.files) {
      if (!key.startsWith(prefix)) continue;
      const rest = key.slice(prefix.length);
      if (rest === "") continue;
      const slash = rest.indexOf("/");
      if (slash < 0) {
        entries.set(rest, {
          name: rest,
          type: "file",
          size: entry.bytes.byteLength,
          mtimeMs: entry.mtimeMs,
        });
      } else {
        const dir = rest.slice(0, slash);
        if (!entries.has(dir)) {
          entries.set(dir, { name: dir, type: "directory" });
        }
      }
    }

    for (const dirPath of this.dirs) {
      if (!dirPath.startsWith(prefix)) continue;
      const rest = dirPath.slice(prefix.length);
      if (rest === "") continue;
      const slash = rest.indexOf("/");
      const name = slash < 0 ? rest : rest.slice(0, slash);
      if (!entries.has(name)) {
        entries.set(name, { name, type: "directory" });
      }
    }

    return [...entries.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  write(path: string, bytes: Uint8Array, options?: FsWriteOptions): FsWriteResult {
    if (path === "" || this.isDirectory(path)) {
      throw new FsError(FsInvalidPathError.create(), `Cannot write to directory: snippet://${path}`);
    }
    const existing = this.files.get(path);
    if (existing !== undefined && options?.overwrite === false) {
      throw new FsError(FsAlreadyExistsError.create(), `Snippet already exists: snippet://${path}`);
    }
    if (existing === undefined && options?.create === false) {
      throw new FsError(FsNotFoundError.create(), `Snippet not found: snippet://${path}`);
    }
    const mtimeMs = Date.now();
    const copy = new Uint8Array(bytes);
    this.files.set(path, { bytes: copy, mtimeMs });
    this.ensureParentDirs(path);
    this.persist();
    return { size: copy.byteLength, mtimeMs, version: String(mtimeMs) };
  }

  mkdir(path: string): void {
    if (path === "") return;
    if (this.files.has(path)) {
      throw new FsError(FsAlreadyExistsError.create(), `File exists at path: snippet://${path}`);
    }
    this.dirs.add(path);
    this.ensureParentDirs(path);
    this.persist();
  }

  remove(path: string, recursive = false): void {
    if (path === "") {
      throw new FsError(FsInvalidPathError.create(), "Cannot remove snippet:// root");
    }
    if (this.files.delete(path)) {
      this.persist();
      return;
    }
    if (this.isDirectory(path)) {
      const prefix = `${path}/`;
      const hasChildren = [...this.files.keys()].some((k) => k.startsWith(prefix));
      if (hasChildren && !recursive) {
        throw new FsError(FsInvalidPathError.create(), `Directory not empty: snippet://${path}`);
      }
      for (const k of [...this.files.keys()]) {
        if (k.startsWith(prefix)) this.files.delete(k);
      }
      for (const d of [...this.dirs]) {
        if (d === path || d.startsWith(prefix)) this.dirs.delete(d);
      }
      this.persist();
      return;
    }
    throw new FsError(FsNotFoundError.create(), `Snippet not found: snippet://${path}`);
  }
}
