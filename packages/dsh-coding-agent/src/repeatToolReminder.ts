const DEFAULT_THRESHOLDS = [3, 5, 8];
const DEFAULT_PREVIEW_CHARS = 500;

const GENTLE_REMINDER =
  "You are repeating the exact same tool call with identical arguments. " +
  "Carefully analyze the previous result before calling again: if the task is " +
  "not complete, try a different approach or different arguments instead of " +
  "repeating the call.";

function detailedReminder(toolName: string, count: number, canonicalArguments: string): string {
  const preview =
    canonicalArguments.length > DEFAULT_PREVIEW_CHARS
      ? `${canonicalArguments.slice(0, DEFAULT_PREVIEW_CHARS)}...`
      : canonicalArguments;
  return (
    "Repeated tool call detected:\n" +
    `- tool: ${toolName}\n` +
    `- consecutive_calls: ${count}\n` +
    `- arguments: ${preview}\n` +
    "The repeated calls are not making progress. Do not call this tool with " +
    "these exact arguments again. Inspect the latest result and choose a " +
    "different action, different arguments, or finish the task if enough " +
    "evidence has been gathered."
  );
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonValue);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = sortJsonValue(record[key]);
    }
    return sorted;
  }
  return value;
}

function canonicalize(rawArguments: string): string {
  try {
    return JSON.stringify(sortJsonValue(JSON.parse(rawArguments)));
  } catch {
    return rawArguments;
  }
}

export class DshRepeatToolTracker {
  private lastKey = "";
  private count = 0;

  record(toolName: string, rawArguments: string): string | undefined {
    const canonical = canonicalize(rawArguments);
    const key = `${toolName}\0${canonical}`;
    if (key === this.lastKey) {
      this.count += 1;
    } else {
      this.lastKey = key;
      this.count = 1;
    }

    if (!DEFAULT_THRESHOLDS.includes(this.count)) return undefined;
    if (this.count === DEFAULT_THRESHOLDS[0]) {
      return GENTLE_REMINDER;
    }
    return detailedReminder(toolName, this.count, canonical);
  }
}
