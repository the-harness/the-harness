export interface DiffLine {
  readonly kind?: "ctx" | "add" | "del";
  readonly type?: "ctx" | "add" | "del";
  readonly text: string;
}
