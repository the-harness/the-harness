import { InvalidOsPathError } from "@harness/fs/types";
import { z } from "zod";

export const NODE_FS_ERROR_KINDS = [
  "not-found",
  "already-exists",
  "permission",
  "conflict",
  "cross-target",
  "unsupported",
  "too-large",
  "invalid-path",
] as const;

export type NodeFsErrorKind = (typeof NODE_FS_ERROR_KINDS)[number];
export const NodeFsErrorKindSchema = z.enum(NODE_FS_ERROR_KINDS);

export const NodeFsErrorPayloadSchema = z.object({
  kind: NodeFsErrorKindSchema,
  message: z.string(),
  readonly: z.boolean().optional(),
  actualVersion: z.string().optional(),
  size: z.number().optional(),
  maxBytes: z.number().optional(),
});

export type NodeFsErrorPayload = Readonly<z.infer<typeof NodeFsErrorPayloadSchema>>;

export function mapNodeFsError(error: unknown): never {
  if (error instanceof NodeFsError) throw error;
  if (error instanceof InvalidOsPathError) {
    throw new NodeFsError({ kind: "invalid-path", message: error.message }, { cause: error });
  }
  if (error instanceof Error && error.name === "AbortError") throw error;
  const errno = error as NodeJS.ErrnoException;
  const message = error instanceof Error ? error.message : String(error);
  switch (errno?.code) {
    case "ENOENT":
      throw new NodeFsError({ kind: "not-found", message }, { cause: error });
    case "EACCES":
    case "EPERM":
      throw new NodeFsError({ kind: "permission", message }, { cause: error });
    case "EROFS":
      throw new NodeFsError({ kind: "permission", message, readonly: true }, { cause: error });
    case "EEXIST":
      throw new NodeFsError({ kind: "already-exists", message }, { cause: error });
    case "EXDEV":
      throw new NodeFsError({ kind: "cross-target", message }, { cause: error });
    case "EISDIR":
    case "ERR_FS_EISDIR":
    case "ENOTDIR":
    case "ENOTEMPTY":
    case "EINVAL":
    case "ELOOP":
    case "ENAMETOOLONG":
      throw new NodeFsError({ kind: "invalid-path", message }, { cause: error });
    default:
      throw error;
  }
}

export class NodeFsError extends Error {
  readonly kind: NodeFsErrorKind;
  readonly readonly?: boolean;
  readonly actualVersion?: string;
  readonly size?: number;
  readonly maxBytes?: number;

  constructor(payload: NodeFsErrorPayload, options?: ErrorOptions) {
    super(payload.message, options);
    this.name = "NodeFsError";
    this.kind = payload.kind;
    this.readonly = payload.readonly;
    this.actualVersion = payload.actualVersion;
    this.size = payload.size;
    this.maxBytes = payload.maxBytes;
  }

  toPayload(): NodeFsErrorPayload {
    return {
      kind: this.kind,
      message: this.message,
      ...(this.readonly !== undefined ? { readonly: this.readonly } : {}),
      ...(this.actualVersion !== undefined ? { actualVersion: this.actualVersion } : {}),
      ...(this.size !== undefined ? { size: this.size } : {}),
      ...(this.maxBytes !== undefined ? { maxBytes: this.maxBytes } : {}),
    };
  }
}

export type NodeFsRpcOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | ({ readonly ok: false } & NodeFsErrorPayload);

export function NodeFsRpcOutcomeSchema<T extends z.ZodTypeAny>(value: T) {
  return z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), value }),
    NodeFsErrorPayloadSchema.extend({ ok: z.literal(false) }),
  ]);
}

export async function toNodeFsRpcOutcome<T>(fn: () => Promise<T>): Promise<NodeFsRpcOutcome<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    if (error instanceof NodeFsError) {
      return { ok: false, ...error.toPayload() };
    }
    throw error;
  }
}

export function unwrapNodeFsRpcOutcome<T>(outcome: NodeFsRpcOutcome<T>): T {
  if (outcome.ok) return outcome.value;
  throw new NodeFsError(outcome);
}

const NODE_STREAM_ERROR_PREFIX = "[NODE_FS_ERROR]";

export function encodeNodeFsStreamError(error: unknown): Error {
  if (error instanceof NodeFsError) {
    return new Error(`${NODE_STREAM_ERROR_PREFIX}${JSON.stringify(error.toPayload())}`, {
      cause: error,
    });
  }
  return error instanceof Error ? error : new Error(String(error));
}

export function decodeNodeFsStreamError(error: unknown): NodeFsError | undefined {
  if (error instanceof NodeFsError) return error;
  const raw =
    error instanceof Error ? error.message : typeof error === "string" ? error : undefined;
  if (!raw || !raw.startsWith(NODE_STREAM_ERROR_PREFIX)) return undefined;
  try {
    const parsed = NodeFsErrorPayloadSchema.safeParse(
      JSON.parse(raw.slice(NODE_STREAM_ERROR_PREFIX.length)),
    );
    if (!parsed.success) return undefined;
    return new NodeFsError(parsed.data, { cause: error });
  } catch {
    return undefined;
  }
}
