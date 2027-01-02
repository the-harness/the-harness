// Copyright (c) 2026 Moonshot AI. Portions adapted from Kimi Code under the MIT License (see ../LICENSE.kimi and ../../NOTICE).

import { TextBlock, ToolResultMessage } from "@harness/llm";
import type { ModelSelectionService } from "@harness/model-selection";
import type { WebSearchResultItem, WebSearchService } from "@harness/web-search";
import { z } from "zod";
import { kimiTool } from "./tool.ts";

const WEB_SEARCH_DESCRIPTION = [
  "Search the web for information. Use this when you need up-to-date information from the internet.",
  "",
  "Each result includes its title, its URL, and a snippet, plus its source site and publication date when available. Results are short summaries, not full pages — when a result looks relevant, call the FetchURL tool on its URL to read the full page content. Fetch only the few URLs you actually need. Prefer specific queries, and refine the query if the results don't contain what you need.",
  "",
  "When you rely on a result in your answer, cite its source URL so the user can verify it.",
  "",
].join("\n");

const UNAVAILABLE_MESSAGE =
  "Web search is no longer configured; the provider was removed after this session started.";

const CITE_NOTE =
  "When you rely on a result in your answer, cite it inline as a markdown link, e.g. [title](url).";

export const webSearchParameters = z.object({
  query: z.string().describe("The query text to search for."),
});

function classifySearchError(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();

  if (name === "AbortError" || lower.includes("abort")) {
    return `Search cancelled: ${message}`;
  }
  if (name === "TimeoutError" || lower.includes("timed out") || lower.includes("timeout")) {
    return `Search timed out: ${message}`;
  }
  if (lower.includes("401") || lower.includes("unauthorized") || lower.includes("auth")) {
    return `Search failed (authentication): ${message}`;
  }
  if (
    lower.includes("http ") ||
    lower.includes("network") ||
    lower.includes("fetch") ||
    name === "TypeError"
  ) {
    return `Search failed (network): ${message}`;
  }
  return `Search failed: ${message}`;
}

function isUnsupportedProviderError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.message.includes("does not support web search") ||
    error.message.startsWith("unknown provider ") ||
    error.message === "no web search provider available"
  );
}

export function createWebSearchTool(
  webSearch: WebSearchService,
  modelSelection: ModelSelectionService,
) {
  return kimiTool({
    name: "WebSearch",
    description: WEB_SEARCH_DESCRIPTION,
    parameters: webSearchParameters,
    async execute(args, ctx) {
      const provider = modelSelection.model?.provider;
      let results: readonly WebSearchResultItem[];
      try {
        results = await webSearch.search({ provider, query: args.query, signal: ctx.abortSignal });
      } catch (error) {
        if (ctx.abortSignal.aborted) throw error;
        if (isUnsupportedProviderError(error)) throw new Error(UNAVAILABLE_MESSAGE);
        throw new Error(classifySearchError(error));
      }

      if (results.length === 0) {
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [TextBlock.create({ text: "No search results found." })],
        });
      }

      let text = "";
      for (const result of results) {
        if (text.length > 0) text += "---\n\n";
        text += `Title: ${result.title}\nURL: ${result.url}\nSnippet: ${result.snippet}\n\n`;
      }
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text: `${text}${CITE_NOTE}` })],
      });
    },
  });
}
