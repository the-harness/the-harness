import { OrderedList } from "@harness/di";
import type { SkillFsSource } from "./fs-provider.ts";

export { SkillFsPath } from "./fs-path.ts";
export { createSkillFsProvider, type SkillFsSource } from "./fs-provider.ts";

interface BuiltinSkillEntry {
  readonly name: string;
  readonly files: ReadonlyMap<string, Uint8Array>;
}

const textEncoder = new TextEncoder();

function encodeBuiltinFiles(files: Readonly<Record<string, string | Uint8Array>>): ReadonlyMap<string, Uint8Array> {
  const map = new Map<string, Uint8Array>();
  for (const [rawKey, content] of Object.entries(files)) {
    const parts = rawKey.replaceAll("\\", "/").split("/").filter((p) => p !== "" && p !== ".");
    if (parts.length === 0 || parts.some((p) => p === "..")) {
      throw new Error(`Invalid builtin skill file path: ${rawKey}`);
    }
    map.set(parts.join("/"), typeof content === "string" ? textEncoder.encode(content) : content);
  }
  return map;
}

export class BuiltinSkillsService implements SkillFsSource {
  private readonly entries = new OrderedList<BuiltinSkillEntry>();

  useSkill(name: string, files: Readonly<Record<string, string | Uint8Array>>): void {
    if (this.entries.values.some((entry) => entry.name === name)) {
      throw new Error(`Builtin skill '${name}' is already registered`);
    }
    this.entries.add({ name, files: encodeBuiltinFiles(files) });
  }

  listNames(): readonly string[] {
    return [...new Set(this.entries.values.map((entry) => entry.name))];
  }

  getFiles(name: string): ReadonlyMap<string, Uint8Array> | undefined {
    let found: ReadonlyMap<string, Uint8Array> | undefined;
    for (const entry of this.entries.values) {
      if (entry.name === name) found = entry.files;
    }
    return found;
  }
}
