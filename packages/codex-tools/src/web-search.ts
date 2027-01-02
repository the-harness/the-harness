// Copyright 2025 OpenAI. Portions adapted from OpenAI Codex under Apache License 2.0 (see ../LICENSE.codex and ../../NOTICE).

import { TextBlock, ToolResultMessage } from "@harness/llm";
import type { ModelSelectionService } from "@harness/model-selection";
import { ZodToolDefinition } from "@harness/tool-call";
import type { WebSearchService } from "@harness/web-search";
import { webSearchParameters } from "./parameters.ts";

const WEB_SEARCH_DESCRIPTION =
  "Search the web for current information. Use this when the answer depends on content that may have changed after your training data, or when the user asks for sources.";

export function createWebSearchTool(
  webSearch: WebSearchService,
  modelSelection: ModelSelectionService,
) {
  return ZodToolDefinition.create({
    name: "web_search",
    description: WEB_SEARCH_DESCRIPTION,
    parameters: webSearchParameters,
    async execute({ query }, ctx) {
      const provider = modelSelection.model?.provider;
      const results = await webSearch.search({ provider, query, signal: ctx.abortSignal });
      if (results.length === 0) {
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [TextBlock.create({ text: `No web results for "${query}".` })],
        });
      }
      const text = results
        .map((item, index) => {
          const snippet = item.snippet.trim();
          const title = item.title.trim() || item.url;
          return snippet.length === 0
            ? `${index + 1}. ${title}\n   ${item.url}`
            : `${index + 1}. ${title}\n   ${item.url}\n   ${snippet}`;
        })
        .join("\n\n");
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text })],
      });
    },
  });
}
