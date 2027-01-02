import {
  deserializeValue,
  ExtensibleVariants,
  serializeValue,
  variant,
} from "@harness/variants";
import { z } from "zod";
import { FsPath } from "./path.ts";

// Extensible: backend adapters and plugins extend FsErrorReason (or its core subclasses).
@variant("core:fs:error")
export abstract class FsErrorReason extends ExtensibleVariants {}

const fsPathSchema = z.lazy(() => FsPath.schema()) as z.ZodType<FsPath>;

@variant("core:fs:error:not-found")
export class FsNotFoundError extends FsErrorReason.withFields({
  path: fsPathSchema,
}) {}

@variant("core:fs:error:already-exists")
export class FsAlreadyExistsError extends FsErrorReason.withFields({
  path: fsPathSchema,
}) {}

@variant("core:fs:error:permission")
export class FsPermissionError extends FsErrorReason.withFields({
  path: fsPathSchema,
  readonly: z.boolean().optional(),
}) {}

@variant("core:fs:error:conflict")
export class FsConflictError extends FsErrorReason.withFields({
  path: fsPathSchema,
  actualVersion: z.string().optional(),
}) {}

@variant("core:fs:error:cross-target")
export class FsCrossTargetError extends FsErrorReason.withFields({
  from: fsPathSchema,
  to: fsPathSchema,
}) {}

@variant("core:fs:error:unsupported")
export class FsUnsupportedError extends FsErrorReason.withFields({
  path: fsPathSchema,
}) {}

@variant("core:fs:error:offline")
export class FsOfflineError extends FsErrorReason.withFields({
  path: fsPathSchema.optional(),
  notFound: z.boolean().optional(),
}) {}

@variant("core:fs:error:too-large")
export class FsTooLargeError extends FsErrorReason.withFields({
  path: fsPathSchema,
  size: z.number(),
  maxBytes: z.number(),
}) {}

@variant("core:fs:error:invalid-path")
export class FsInvalidPathError extends FsErrorReason.withFields({
  path: fsPathSchema.optional(),
}) {}

function defaultFsErrorMessage(reason: FsErrorReason): string {
  return ExtensibleVariants.getVariantChain(reason).at(-1) ?? "Filesystem error";
}

export class FsError extends Error {
  readonly reason: FsErrorReason;

  constructor(reason: FsErrorReason, message?: string, options?: ErrorOptions) {
    super(message ?? defaultFsErrorMessage(reason), options);
    this.name = "FsError";
    this.reason = reason;
  }
}

export type FsRpcOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly reason: FsErrorReason;
      readonly message: string;
    };

export function FsRpcOutcomeSchema<T extends z.ZodTypeAny>(value: T) {
  return z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), value }),
    z.object({
      ok: z.literal(false),
      reason: FsErrorReason.schema(),
      message: z.string(),
    }),
  ]);
}

export async function toFsRpcOutcome<T>(fn: () => Promise<T>): Promise<FsRpcOutcome<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    if (error instanceof FsError) {
      return {
        ok: false,
        reason: error.reason,
        message: error.message,
      };
    }
    throw error;
  }
}

export function unwrapFsRpcOutcome<T>(outcome: FsRpcOutcome<T>): T {
  if (outcome.ok) return outcome.value;
  throw new FsError(outcome.reason, outcome.message);
}

const STREAM_ERROR_PREFIX = "[FS_ERROR]";

export function encodeFsStreamError(error: unknown): Error {
  if (error instanceof FsError) {
    const payload = JSON.stringify({
      reason: serializeValue(error.reason),
      message: error.message,
    });
    return new Error(`${STREAM_ERROR_PREFIX}${payload}`, { cause: error });
  }
  return error instanceof Error ? error : new Error(String(error));
}

export function decodeFsStreamError(error: unknown): FsError | undefined {
  if (error instanceof FsError) return error;
  const raw =
    error instanceof Error ? error.message : typeof error === "string" ? error : undefined;
  if (!raw || !raw.startsWith(STREAM_ERROR_PREFIX)) return undefined;
  try {
    const parsed = JSON.parse(raw.slice(STREAM_ERROR_PREFIX.length)) as {
      reason?: unknown;
      message?: unknown;
    };
    const reason = deserializeValue(parsed.reason);
    if (!(reason instanceof FsErrorReason)) return undefined;
    const message = typeof parsed.message === "string" ? parsed.message : undefined;
    return new FsError(reason, message, { cause: error });
  } catch {
    return undefined;
  }
}
