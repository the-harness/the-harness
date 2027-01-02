import type {
  ContentBlock as AcpContentBlock,
  ToolCallContent,
  ToolKind,
} from "@agentclientprotocol/sdk";
import {
  ImageBlock,
  TextBlock,
  ThinkingBlock,
  type ContentBlock,
} from "@harness/llm";

export function acpPromptToHarnessContent(
  prompt: readonly AcpContentBlock[],
): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  for (const item of prompt) {
    switch (item.type) {
      case "text": {
        blocks.push(TextBlock.create({ text: item.text }));
        break;
      }
      case "image": {
        blocks.push(
          ImageBlock.create({
            mimeType: item.mimeType,
            data: item.data,
            url: item.uri ?? undefined,
          }),
        );
        break;
      }
      case "resource": {
        const { resource } = item;
        if ("text" in resource) {
          const header = resource.uri ? `[Resource: ${resource.uri}]\n` : "";
          blocks.push(TextBlock.create({ text: `${header}${resource.text}` }));
        } else if ("blob" in resource) {
          const mime = resource.mimeType ?? "application/octet-stream";
          if (mime.startsWith("image/")) {
            blocks.push(
              ImageBlock.create({
                mimeType: mime,
                data: resource.blob,
                url: resource.uri,
              }),
            );
          } else {
            blocks.push(
              TextBlock.create({
                text: `[Binary resource: ${resource.uri} (${mime})]`,
              }),
            );
          }
        }
        break;
      }
      case "resource_link": {
        const label = item.title ? `${item.title} (${item.uri})` : item.uri;
        const desc = item.description ? `: ${item.description}` : "";
        blocks.push(TextBlock.create({ text: `[Resource link: ${label}${desc}]` }));
        break;
      }
      case "audio": {
        blocks.push(
          TextBlock.create({
            text: `[Unsupported audio attachment (${item.mimeType})]`,
          }),
        );
        break;
      }
    }
  }
  return blocks;
}

export function harnessContentToAcpBlocks(
  content: readonly ContentBlock[],
): AcpContentBlock[] {
  const out: AcpContentBlock[] = [];
  for (const block of content) {
    if (block instanceof TextBlock) {
      out.push({ type: "text", text: block.text });
    } else if (block instanceof ImageBlock) {
      if (block.data) {
        out.push({
          type: "image",
          mimeType: block.mimeType,
          data: block.data,
          uri: block.url ?? null,
        });
      } else if (block.url) {
        out.push({
          type: "resource_link",
          name: block.filename ?? "image",
          uri: block.url,
          mimeType: block.mimeType,
        });
      }
    } else if (block instanceof ThinkingBlock && block.thinking) {
      out.push({ type: "text", text: block.thinking });
    }
  }
  return out;
}

export function harnessContentToToolCallContent(
  content: readonly ContentBlock[],
): ToolCallContent[] {
  return harnessContentToAcpBlocks(content).map((block) => ({
    type: "content" as const,
    content: block,
  }));
}

export function inferToolKind(toolName: string): ToolKind {
  const normalized = toolName.toLowerCase();
  if (
    normalized === "read" ||
    normalized === "read_file" ||
    normalized === "view_file" ||
    normalized.includes("read")
  ) {
    return "read";
  }
  if (
    normalized === "write" ||
    normalized === "edit" ||
    normalized === "apply_patch" ||
    normalized === "write_file" ||
    normalized.includes("edit") ||
    normalized.includes("write") ||
    normalized.includes("patch")
  ) {
    return "edit";
  }
  if (normalized.includes("delete") || normalized.includes("remove")) {
    return "delete";
  }
  if (normalized.includes("move") || normalized.includes("rename")) {
    return "move";
  }
  if (
    normalized === "grep" ||
    normalized === "glob" ||
    normalized === "find" ||
    normalized === "search" ||
    normalized.includes("search") ||
    normalized.includes("find")
  ) {
    return "search";
  }
  if (
    normalized === "bash" ||
    normalized === "sh" ||
    normalized === "exec_command" ||
    normalized === "write_stdin" ||
    normalized.includes("exec") ||
    normalized.includes("shell") ||
    normalized.includes("terminal")
  ) {
    return "execute";
  }
  if (normalized.includes("fetch") || normalized.includes("web")) {
    return "fetch";
  }
  if (normalized.includes("think") || normalized.includes("plan")) {
    return "think";
  }
  return "other";
}
