import type { QuickJSContext, QuickJSHandle } from "quickjs-emscripten-core";
import type { CodexQuickJsOutputItem } from "./types.ts";

export function toQuickJsValue(context: QuickJSContext, value: unknown): QuickJSHandle {
  if (value === undefined) return context.undefined;
  const json = JSON.stringify(value);
  if (json === undefined) return context.undefined;
  const jsonHandle = context.newString(json);
  const globalJson = context.getProp(context.global, "JSON");
  const parseFn = context.getProp(globalJson, "parse");
  const parsed = context.callFunction(parseFn, globalJson, jsonHandle);
  jsonHandle.dispose();
  parseFn.dispose();
  globalJson.dispose();
  if (parsed.error) {
    parsed.error.dispose();
    return context.undefined;
  }
  return parsed.value;
}

export function formatError(error: unknown): string {
  if (error instanceof Error) return error.stack ?? error.message;
  if (typeof error === "object" && error !== null) {
    const record = error as Record<string, unknown>;
    if (typeof record["stack"] === "string" && record["stack"].length > 0) return record["stack"];
    if (typeof record["message"] === "string") {
      return typeof record["name"] === "string"
        ? `${record["name"]}: ${record["message"]}`
        : record["message"];
    }
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }
  return String(error);
}

export function formatTextValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "undefined";
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export function parseMediaInput(kind: "image" | "audio", value: unknown): CodexQuickJsOutputItem {
  if (typeof value === "string") {
    const match = /^data:([^;,]+);base64,(.+)$/.exec(value);
    if (!match) throw new TypeError(`${kind}() string input must be a base64 data URL`);
    return { type: kind, mimeType: match[1]!, data: match[2]! };
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const urlField = kind === "image" ? record["image_url"] : record["audio_url"];
    if (typeof urlField === "string") {
      const parsed = parseMediaInput(kind, urlField);
      if (kind === "image" && parsed.type === "image") {
        const detail = record["detail"];
        if (detail === "auto" || detail === "low" || detail === "high" || detail === "original") {
          return { ...parsed, detail };
        }
      }
      return parsed;
    }
    const data = record["data"];
    const mimeType = record["mimeType"] ?? record["mime_type"];
    if (typeof data !== "string" || typeof mimeType !== "string") {
      throw new TypeError(`${kind}() requires a data URL or { data, mimeType } object`);
    }
    if (kind === "image") {
      const detail = record["detail"];
      return {
        type: "image",
        mimeType,
        data,
        ...(detail === "auto" || detail === "low" || detail === "high" || detail === "original"
          ? { detail }
          : {}),
      };
    }
    return { type: "audio", mimeType, data };
  }
  throw new TypeError(`${kind}() expects a data URL string or { data, mimeType } object`);
}

export function parseContentBlock(value: unknown): CodexQuickJsOutputItem {
  if (typeof value === "string") return { type: "text", text: value };
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    if (record["type"] === "text" && typeof record["text"] === "string") {
      return { type: "text", text: record["text"] };
    }
    if (record["type"] === "image") return parseMediaInput("image", record);
    if (record["type"] === "audio") return parseMediaInput("audio", record);
  }
  return { type: "text", text: formatTextValue(value) };
}
