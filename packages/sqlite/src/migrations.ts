import { readdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type SqliteMigrationDb = Pick<DatabaseSync, "exec" | "prepare">;

export interface SqliteMigration {
  readonly up: (db: SqliteMigrationDb) => void;
}

export type SqliteMigrationLoader = () => Promise<{ readonly default: SqliteMigration }>;

export interface SqliteTable {
  readonly schema: string;
  readonly migrations: readonly SqliteMigrationLoader[];
}

export function defineTable(
  schema: string,
  migrations: readonly SqliteMigrationLoader[] = [],
): SqliteTable {
  return Object.freeze({
    schema,
    migrations: Object.freeze([...migrations]),
  });
}

export function defineMigration(up: (db: SqliteMigrationDb) => void): SqliteMigration {
  return Object.freeze({ up });
}

export interface TableColumnInfo {
  readonly name: string;
  readonly type: string;
  readonly notnull: number;
  readonly dflt_value: string | null;
  readonly pk: number;
  readonly hidden: number;
}

export interface TableIndexInfo {
  readonly name: string;
  readonly sql: string;
}

export interface ParsedTableSchema {
  readonly name: string;
  readonly columns: readonly TableColumnInfo[];
  readonly indexes: readonly TableIndexInfo[];
}

const SCHEMA_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS "_sqlite_schema" (
    namespace TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )
`;

const MAX_BACKUPS = 3;

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function normalizeSql(sql: string): string {
  return sql.replace(/\s+/g, " ").trim().toLowerCase();
}

function normalizeType(type: string): string {
  return type.replace(/\s+/g, " ").trim().toUpperCase();
}

export function ensureSchemaTable(db: DatabaseSync): void {
  db.exec(SCHEMA_TABLE_SQL);
}

const parsedSchemaCache = new Map<string, ParsedTableSchema>();

export function inspectTableSchema(schema: string): ParsedTableSchema {
  const cached = parsedSchemaCache.get(schema);
  if (cached) return cached;
  const mem = new DatabaseSync(":memory:");
  try {
    mem.exec(schema);
    const tables = mem
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      )
      .all() as Array<{ readonly name: string }>;
    if (tables.length !== 1) {
      throw new Error(
        `defineTable() must declare exactly one table, got ${tables.length}${tables.length > 1 ? ` (${tables.map((t) => t.name).join(", ")})` : ""}`,
      );
    }
    const name = tables[0]!.name;
    const strayIndexes = mem
      .prepare(
        "SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL AND tbl_name != ?",
      )
      .all(name) as Array<{ readonly name: string; readonly tbl_name: string }>;
    if (strayIndexes.length > 0) {
      throw new Error(
        `defineTable() for "${name}" declared indexes on other tables: ${strayIndexes.map((i) => `${i.name} on ${i.tbl_name}`).join(", ")}`,
      );
    }
    const columns = readTableColumns(mem, name);
    const indexes = readTableIndexes(mem, name);
    const parsed: ParsedTableSchema = { name, columns, indexes };
    parsedSchemaCache.set(schema, parsed);
    return parsed;
  } finally {
    mem.close();
  }
}

export function readTableColumns(db: DatabaseSync, tableName: string): TableColumnInfo[] {
  return (
    db.prepare(`PRAGMA table_xinfo(${quoteIdent(tableName)})`).all() as unknown as TableColumnInfo[]
  ).filter((col) => col.hidden !== 1);
}

export function readTableIndexes(db: DatabaseSync, tableName: string): TableIndexInfo[] {
  return db
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL",
    )
    .all(tableName) as unknown as TableIndexInfo[];
}

export function findColumnMismatches(
  actual: readonly TableColumnInfo[],
  expected: readonly TableColumnInfo[],
): string[] {
  const actualMap = new Map(actual.map((col) => [col.name, col]));
  const expectedMap = new Map(expected.map((col) => [col.name, col]));
  const diffs: string[] = [];

  for (const [name, exp] of expectedMap) {
    const act = actualMap.get(name);
    if (!act) {
      diffs.push(`missing column "${name}"`);
      continue;
    }
    if (normalizeType(act.type) !== normalizeType(exp.type)) {
      diffs.push(`column "${name}" type mismatch: got "${act.type}", expected "${exp.type}"`);
    }
    if (act.notnull !== exp.notnull) {
      diffs.push(`column "${name}" NOT NULL mismatch: got ${act.notnull}, expected ${exp.notnull}`);
    }
    if (act.pk !== exp.pk) {
      diffs.push(`column "${name}" PRIMARY KEY mismatch: got ${act.pk}, expected ${exp.pk}`);
    }
    if (act.dflt_value !== exp.dflt_value) {
      const formatDefault = (value: string | null) => (value === null ? "none" : `"${value}"`);
      diffs.push(
        `column "${name}" DEFAULT mismatch: got ${formatDefault(act.dflt_value)}, expected ${formatDefault(exp.dflt_value)}`,
      );
    }
  }

  for (const name of actualMap.keys()) {
    if (!expectedMap.has(name)) {
      diffs.push(`unexpected extra column "${name}"`);
    }
  }

  return diffs;
}

export function syncTableIndexes(
  db: DatabaseSync,
  tableName: string,
  expected: readonly TableIndexInfo[],
): void {
  const actual = readTableIndexes(db, tableName);
  const actualMap = new Map(actual.map((idx) => [idx.name, idx]));
  const expectedMap = new Map(expected.map((idx) => [idx.name, idx]));

  for (const [name, act] of actualMap) {
    const exp = expectedMap.get(name);
    if (!exp || normalizeSql(act.sql) !== normalizeSql(exp.sql)) {
      db.exec(`DROP INDEX ${quoteIdent(name)}`);
    }
  }

  for (const [name, exp] of expectedMap) {
    const act = actualMap.get(name);
    if (!act || normalizeSql(act.sql) !== normalizeSql(exp.sql)) {
      db.exec(exp.sql);
    }
  }
}

export function hasIndexDiff(
  db: DatabaseSync,
  tableName: string,
  expected: readonly TableIndexInfo[],
): boolean {
  const actual = readTableIndexes(db, tableName);
  if (actual.length !== expected.length) return true;
  const actualMap = new Map(actual.map((idx) => [idx.name, idx]));
  for (const exp of expected) {
    const act = actualMap.get(exp.name);
    if (!act || normalizeSql(act.sql) !== normalizeSql(exp.sql)) return true;
  }
  return false;
}

export function backupDatabase(db: DatabaseSync, dbPath: string): string {
  const dir = dirname(dbPath);
  const base = basename(dbPath);
  const prefix = `${base}.backup-`;
  const stamp = new Date().toISOString().replaceAll(":", "").replaceAll(".", "-");
  const backupPath = join(dir, `${prefix}${stamp}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`);
  db.prepare("VACUUM INTO ?").run(backupPath);

  const backups = readdirSync(dir)
    .filter((entry) => entry.startsWith(prefix))
    .sort();
  while (backups.length > MAX_BACKUPS) {
    const oldest = backups.shift()!;
    rmSync(join(dir, oldest), { force: true });
  }
  return backupPath;
}
