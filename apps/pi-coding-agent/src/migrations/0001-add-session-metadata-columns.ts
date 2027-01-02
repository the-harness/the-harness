import { defineMigration } from "@harness/sqlite";

const addedColumns = [
  ["parent_id", "TEXT"],
  ["name", "TEXT"],
  ["created_at", "INTEGER"],
  ["deleted_at", "INTEGER"],
  ["model_provider", "TEXT"],
  ["model_id", "TEXT"],
  ["thinking", "TEXT"],
] as const;

export default defineMigration((db) => {
  const existing = new Set(
    (
      db.prepare("SELECT name FROM pragma_table_info('pi_cli_sessions')").all() as Array<{
        readonly name: string;
      }>
    ).map(({ name }) => name),
  );
  for (const [name, type] of addedColumns) {
    if (!existing.has(name)) {
      db.exec(`ALTER TABLE pi_cli_sessions ADD COLUMN ${name} ${type}`);
    }
  }
});
