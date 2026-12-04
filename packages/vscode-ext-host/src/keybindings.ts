import type { ContributedKeybinding } from "./menu-contributions.ts";

interface KeyChordPart {
  readonly ctrl: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
  readonly key: string;
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
const isLinux = typeof navigator !== "undefined" && /Linux/.test(navigator.platform);
const isWindows = typeof navigator !== "undefined" && /Win/.test(navigator.platform);

export function platformKeybinding(kb: ContributedKeybinding): string {
  if (isMac && kb.mac) return kb.mac;
  if (isLinux && kb.linux) return kb.linux;
  if (isWindows && kb.win) return kb.win;
  return kb.key;
}

function normalizeKeyName(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower === "esc") return "escape";
  if (lower === "space") return " ";
  if (lower === "up") return "arrowup";
  if (lower === "down") return "arrowdown";
  if (lower === "left") return "arrowleft";
  if (lower === "right") return "arrowright";
  if (lower === "oem_plus" || lower === "equal") return "=";
  if (lower === "oem_minus" || lower === "minus") return "-";
  if (lower === "oem_comma" || lower === "comma") return ",";
  if (lower === "oem_period" || lower === "period") return ".";
  if (lower === "oem_2" || lower === "slash") return "/";
  if (lower === "oem_3" || lower === "backquote") return "`";
  return lower;
}

export function parseKeybinding(spec: string): KeyChordPart[] {
  return spec
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => {
      const segments = part.split("+").map((s) => s.trim().toLowerCase());
      const key = normalizeKeyName(segments.pop() ?? "");
      const mods = new Set(segments);
      const hasCmd = mods.has("cmd") || mods.has("meta") || (isMac && mods.has("ctrlcmd"));
      const hasCtrl = mods.has("ctrl") || (!isMac && mods.has("ctrlcmd"));
      return {
        ctrl: hasCtrl,
        shift: mods.has("shift"),
        alt: mods.has("alt") || mods.has("option"),
        meta: hasCmd,
        key,
      };
    });
}

export function formatKeybinding(spec: string): string {
  const parts = parseKeybinding(spec);
  return parts
    .map((p) => {
      const tokens: string[] = [];
      if (isMac) {
        if (p.ctrl) tokens.push("⌃");
        if (p.alt) tokens.push("⌥");
        if (p.shift) tokens.push("⇧");
        if (p.meta) tokens.push("⌘");
        tokens.push(p.key.length === 1 ? p.key.toUpperCase() : p.key);
        return tokens.join("");
      }
      if (p.ctrl) tokens.push("Ctrl");
      if (p.alt) tokens.push("Alt");
      if (p.shift) tokens.push("Shift");
      if (p.meta) tokens.push("Meta");
      tokens.push(p.key.length === 1 ? p.key.toUpperCase() : p.key);
      return tokens.join("+");
    })
    .join(" ");
}

export function matchesKeyChord(event: KeyboardEvent, chord: KeyChordPart): boolean {
  const key = normalizeKeyName(event.key);
  if (key !== chord.key) return false;
  return (
    event.ctrlKey === chord.ctrl &&
    event.shiftKey === chord.shift &&
    event.altKey === chord.alt &&
    event.metaKey === chord.meta
  );
}
