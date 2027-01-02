import { extractText, SystemMessage, TextBlock, type Message } from "@harness/llm";
import { LlmModelInfo } from "@harness/model";
import { z } from "zod";

export const ModelSystemPromptUpdateField = LlmModelInfo.defineField(
  "core:llm-system-prompt:system-prompt-update",
  z.enum(["in-history", "leading-only"]),
);

export interface ProjectedSystemPrompt {
  readonly systemPrompt?: string;
  readonly messages: readonly Message[];
}

function updateSection(
  sections: Map<string, SystemMessage>,
  sectionId: string,
  message: SystemMessage,
): void {
  if (message.content.length === 0) {
    sections.delete(sectionId);
  } else {
    sections.set(sectionId, message);
  }
}

export function projectSystemPrompt(
  messages: readonly Message[],
  inHistory: boolean,
): ProjectedSystemPrompt {
  const baseParts: string[] = [];
  const sections = new Map<string, SystemMessage>();
  const projected: Message[] = [];
  const render = () =>
    [...baseParts, ...Array.from(sections.values(), (section) => extractText(section.content))]
      .filter(Boolean)
      .join("\n\n");
  let leading = "";
  let effective = "";

  for (const message of messages) {
    if (!(message instanceof SystemMessage)) {
      projected.push(message);
      continue;
    }

    if (message.sectionId === undefined) {
      const text = extractText(message.content);
      if (text) baseParts.push(text);
    } else {
      updateSection(sections, message.sectionId, message);
    }
    if (!inHistory) continue;
    const next = render();
    if (next === effective) continue;
    effective = next;
    if (projected.length === 0) {
      leading = next;
    } else {
      projected.push(
        SystemMessage.create({
          id: message.id,
          content: next ? [TextBlock.create({ text: next })] : [],
        }),
      );
    }
  }

  const systemPrompt = inHistory ? leading : render();
  return {
    systemPrompt: systemPrompt || undefined,
    messages: projected,
  };
}
