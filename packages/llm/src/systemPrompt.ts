import { SystemMessage } from "./message.ts";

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

export function snapshotSystemPrompt(messages: readonly SystemMessage[]): readonly SystemMessage[] {
  const base: SystemMessage[] = [];
  const sections = new Map<string, SystemMessage>();
  for (const message of messages) {
    if (message.sectionId === undefined) {
      base.push(message);
    } else {
      updateSection(sections, message.sectionId, message);
    }
  }
  return [...base, ...sections.values()];
}
