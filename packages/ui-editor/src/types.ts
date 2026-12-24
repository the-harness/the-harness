import {
  FsError,
  FsErrorReason,
  type FsCapabilities,
  type FsPath,
} from "@harness/fs";
import type { editor } from "monaco-editor";
import { markRaw } from "vue";
import type { EditorDraftStore, EditorDraftStoreOptions } from "./draft-store.ts";

export const MAX_EDITABLE_BYTES = 2 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8192;
const utf8Decoder = new TextDecoder("utf-8");
const utf8Encoder = new TextEncoder();

export const OFFLINE_CAPABILITIES: FsCapabilities = Object.freeze({
  read: false,
  write: false,
  watch: false,
  listDir: false,
});

export interface EditorDocument {
  readonly id: number;
  readonly key: string;
  readonly path: FsPath;
  readonly name: string;
  readonly displayPath: string;
  capabilities: FsCapabilities;
  language: string;
  content: string;
  savedContent: string;
  mtimeMs: number;
  version?: string;
  size: number;
  loading: boolean;
  binary: boolean;
  tooLarge: boolean;
  offline: boolean;
  externalDeleted: boolean;
  externalChanged: boolean;
  error?: string;
  errorReason?: FsErrorReason;
}

export interface DocumentLocation {
  readonly key: string;
  readonly path: FsPath;
  readonly name: string;
  readonly displayPath: string;
}

export interface OpenEditorDocument extends EditorDocument {
  location: DocumentLocation;
}

export type LanguageResolver = (filePath: string, firstLine?: string) => string | undefined;
export type EditorMountHook = (path: FsPath, editor: unknown) => (() => void) | void;
export type ModelEditListener = (
  document: EditorDocument,
  previousContent: string,
  event: editor.IModelContentChangedEvent,
) => void;
export type EditorSaveParticipant = (document: EditorDocument) => void | Promise<void>;
export type PathInScopePredicate = (path: FsPath) => boolean;

export interface UiEditorServiceOptions {
  readonly draftStore?: EditorDraftStore | EditorDraftStoreOptions;
}

export function makeLocation(path: FsPath): DocumentLocation {
  const rawPath = markRaw(path);
  return {
    key: rawPath.key,
    path: rawPath,
    name: rawPath.basename ?? "(unknown)",
    displayPath: rawPath.display ?? rawPath.key,
  };
}

export function decodeContent(bytes: Uint8Array): { readonly binary: boolean; readonly content: string } {
  const sample = bytes.subarray(0, BINARY_SNIFF_BYTES);
  if (sample.includes(0)) {
    return { binary: true, content: "" };
  }
  return { binary: false, content: utf8Decoder.decode(bytes) };
}

export function encodeUtf8(content: string): Uint8Array {
  return utf8Encoder.encode(content);
}

export function extractErrorReason(error: unknown): FsErrorReason | undefined {
  return error instanceof FsError ? markRaw(error.reason) : undefined;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}
