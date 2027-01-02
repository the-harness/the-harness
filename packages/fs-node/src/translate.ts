import {
  FsAlreadyExistsError,
  FsConflictError,
  FsCrossTargetError,
  FsError,
  FsInvalidPathError,
  FsNotFoundError,
  FsPermissionError,
  FsTooLargeError,
  FsUnsupportedError,
  type FsPath,
} from "@harness/fs";
import { NodeFsError, type NodeFsErrorPayload } from "./errors.ts";

export type NodeFsErrorContext =
  | {
      readonly path: FsPath;
      readonly from?: undefined;
      readonly to?: undefined;
      readonly cause?: unknown;
    }
  | {
      readonly path?: FsPath;
      readonly from: FsPath;
      readonly to: FsPath;
      readonly cause?: unknown;
    };

export function nodeFsErrorToFsError(
  error: NodeFsError | NodeFsErrorPayload,
  context: NodeFsErrorContext,
): FsError {
  const payload = error instanceof NodeFsError ? error.toPayload() : error;
  const cause = context.cause ?? (error instanceof Error ? error : undefined);
  const path: FsPath = context.from !== undefined ? (context.path ?? context.from) : context.path;
  const from: FsPath = context.from !== undefined ? context.from : context.path;
  const to: FsPath = context.from !== undefined ? context.to : context.path;
  switch (payload.kind) {
    case "not-found":
      return new FsError(FsNotFoundError.create({ path }), payload.message, { cause });
    case "already-exists":
      return new FsError(FsAlreadyExistsError.create({ path }), payload.message, { cause });
    case "permission":
      return new FsError(
        FsPermissionError.create({
          path,
          ...(payload.readonly !== undefined ? { readonly: payload.readonly } : {}),
        }),
        payload.message,
        { cause },
      );
    case "conflict":
      return new FsError(
        FsConflictError.create({
          path,
          ...(payload.actualVersion !== undefined ? { actualVersion: payload.actualVersion } : {}),
        }),
        payload.message,
        { cause },
      );
    case "cross-target":
      return new FsError(FsCrossTargetError.create({ from, to }), payload.message, { cause });
    case "unsupported":
      return new FsError(FsUnsupportedError.create({ path }), payload.message, { cause });
    case "too-large":
      return new FsError(
        FsTooLargeError.create({
          path,
          size: payload.size ?? 0,
          maxBytes: payload.maxBytes ?? 0,
        }),
        payload.message,
        { cause },
      );
    case "invalid-path":
      return new FsError(FsInvalidPathError.create({ path }), payload.message, { cause });
  }
}
