// Copyright (c) 2026 Moonshot AI. Portions adapted from Kimi Code under the MIT License (see ../LICENSE.kimi and ../../NOTICE).

import { TextBlock, ToolResultMessage } from "@harness/llm";
import { z } from "zod";
import { kimiTool } from "./tool.ts";

const FETCH_URL_DESCRIPTION = [
  "Fetch content from a URL. The content is returned either as the main text extracted from the page, or as the full response body verbatim; a note at the top of the result states which of the two you received, so you can judge how complete it is. Use this when you need to read a specific web page.",
  "",
  "Only fully-formed public `http`/`https` URLs are supported; other schemes and private or loopback addresses are not fetched. Very large pages may be truncated or refused. The fetch carries no login or session for the target site, so pages behind authentication (private repositories, internal dashboards) return a login page or an error instead of the real content — if the text you get back looks like a generic landing or sign-in page, treat that as the login wall, not the answer, and reach the content through a credentialed route (an authenticated CLI or MCP tool) instead.",
  "",
].join("\n");

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36";

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECT_HOPS = 10;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export const fetchUrlParameters = z.object({
  url: z.string().describe("The URL to fetch content from."),
});

type UrlFetchKind = "passthrough" | "extracted";

interface UrlFetchResult {
  readonly content: string;
  readonly kind: UrlFetchKind;
}

class HttpFetchError extends Error {
  override readonly name = "HttpFetchError";

  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(text: string): string {
  return text.replaceAll(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, name: string) => {
    if (name.startsWith("#")) {
      const code = name[1] === "x" || name[1] === "X"
        ? Number.parseInt(name.slice(2), 16)
        : Number.parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : match;
    }
    return HTML_ENTITIES[name.toLowerCase()] ?? match;
  });
}

/** Main content extraction without Readability: prefers article/main/body and preserves paragraph breaks. */
function extractMainContent(html: string): string {
  const title = decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").trim();
  const container = /<(article|main|body)\b[^>]*>([\s\S]*)<\/\1>/i.exec(html)?.[2] ?? html;
  const text = decodeEntities(
    container
      .replaceAll(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
      .replaceAll(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
      .replaceAll(/<br\s*\/?>/gi, "\n")
      .replaceAll(/<\/(p|div|section|article|main|li|h[1-6]|tr|blockquote|pre)>/gi, "\n")
      .replaceAll(/<[^>]+>/g, ""),
  )
    .replaceAll(/[ \t\f\v]+/g, " ")
    .replaceAll(/\n[ \t]*\n[ \t]*\n+/g, "\n\n")
    .trim();

  if (text.length === 0) {
    throw new Error(
      "Failed to extract meaningful content from the page. The page may require JavaScript to render.",
    );
  }
  return title.length > 0 ? `# ${title}\n\n${text}` : text;
}

function validateFetchUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid URL: "${url}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported URL scheme "${parsed.protocol}" — only http(s) allowed.`);
  }
}

async function fetchFollowingRedirects(url: string, signal: AbortSignal): Promise<Response> {
  let currentUrl = url;
  let redirects = 0;
  for (;;) {
    validateFetchUrl(currentUrl);
    const response = await fetch(currentUrl, {
      method: "GET",
      headers: { "User-Agent": DEFAULT_USER_AGENT },
      signal,
      redirect: "manual",
    });
    if (!REDIRECT_STATUSES.has(response.status)) return response;
    const location = response.headers.get("location");
    if (location === null) return response;
    await response.body?.cancel().catch(() => {});
    if (redirects >= MAX_REDIRECT_HOPS) {
      throw new Error(
        `Too many redirects while fetching "${url}" (limit ${MAX_REDIRECT_HOPS}).`,
      );
    }
    redirects += 1;
    currentUrl = new URL(location, currentUrl).toString();
  }
}

async function fetchUrl(url: string, signal: AbortSignal): Promise<UrlFetchResult> {
  const response = await fetchFollowingRedirects(url, signal);
  if (response.status >= 400) {
    await response.body?.cancel().catch(() => {});
    throw new HttpFetchError(
      response.status,
      `HTTP ${response.status} ${response.statusText}`,
    );
  }

  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    const declaredBytes = Number(contentLength);
    if (Number.isFinite(declaredBytes) && declaredBytes > DEFAULT_MAX_BYTES) {
      await response.body?.cancel().catch(() => {});
      throw new Error(
        `Response body too large: ${declaredBytes} bytes exceeds maxBytes (${DEFAULT_MAX_BYTES}).`,
      );
    }
  }

  const body = await response.text();
  const actualBytes = Buffer.byteLength(body, "utf8");
  if (actualBytes > DEFAULT_MAX_BYTES) {
    throw new Error(
      `Response body too large: ${actualBytes} bytes exceeds maxBytes (${DEFAULT_MAX_BYTES}).`,
    );
  }

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  if (contentType.startsWith("text/plain") || contentType.startsWith("text/markdown")) {
    return { content: body, kind: "passthrough" };
  }
  return { content: extractMainContent(body), kind: "extracted" };
}

export function createFetchUrlTool() {
  return kimiTool({
    name: "FetchURL",
    description: FETCH_URL_DESCRIPTION,
    parameters: fetchUrlParameters,
    async execute(args, ctx) {
      let result: UrlFetchResult;
      try {
        result = await fetchUrl(args.url, ctx.abortSignal);
      } catch (error) {
        if (ctx.abortSignal.aborted) throw error;
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof HttpFetchError) {
          throw new Error(`Failed to fetch URL. Status: ${error.status}. ${message}`);
        }
        throw new Error(`Failed to fetch URL due to network error: ${args.url}. ${message}`);
      }

      if (!result.content) {
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [TextBlock.create({ text: "The response body is empty." })],
        });
      }

      const note = result.kind === "passthrough"
        ? "The returned content is the full response body, returned verbatim."
        : "The returned content is the main text extracted from the page.";
      const citation =
        "If you use it in your answer, cite this page as a markdown link, e.g. [title](url).";
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text: `${note} ${citation}\n\n${result.content}` })],
      });
    },
  });
}
