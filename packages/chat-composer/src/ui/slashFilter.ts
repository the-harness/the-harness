import type { UiSlashCommand } from "@harness/slash-commands/ui";

export function filterSlashCommands(
  commands: readonly UiSlashCommand[],
  query: string,
): readonly UiSlashCommand[] {
  if (!query) return commands;
  const q = query.toLowerCase();
  const exact: UiSlashCommand[] = [];
  const prefix: UiSlashCommand[] = [];
  const substring: UiSlashCommand[] = [];
  const desc: UiSlashCommand[] = [];
  for (const cmd of commands) {
    const name = cmd.name.toLowerCase();
    if (name === q) exact.push(cmd);
    else if (name.startsWith(q)) prefix.push(cmd);
    else if (name.includes(q)) substring.push(cmd);
    else if (cmd.description.toLowerCase().includes(q)) desc.push(cmd);
  }
  return [...exact, ...prefix, ...substring, ...desc];
}
