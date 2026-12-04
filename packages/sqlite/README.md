```ts
type SqliteServiceOptions =
  | { readonly path: string } // 拥有 SQLite 文件或 ":memory:" 连接
  | { readonly source: SqliteService }; // 借用同一连接和写入队列，scope 销毁不会关闭连接

type SqliteMutation = readonly [sql: string, ...values: SQLInputValue[]]; // 每项对应一条 SQL 写语句

class SqliteService {
  constructor(options: SqliteServiceOptions);
  createTable(name: string, definition: string): void; // 初始化业务表结构
  write(prepare: () => readonly SqliteMutation[]): void; // 在 prepare 内构造 SQL 和参数快照。同一同步段原子提交，任一写入失败即停止后续提交
  read<Row = Record<string, SQLOutputValue>>(sql: string, ...values: SQLInputValue[]): Row[]; // 查询已提交数据，不等待写队列
  flush(): Promise<void>; // 等待调用时已受理的批次落盘，该批次入队或提交失败时拒绝
  close(): Promise<void>; // 所有者停止受理并关闭连接；借用者仅等待待写批次
}
```
