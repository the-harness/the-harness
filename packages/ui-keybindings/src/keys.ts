export interface KeyChordPart {
  readonly ctrl: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
  readonly key: string;
}

export interface PlatformKeySpec {
  readonly key: string;
  readonly mac?: string;
  readonly linux?: string;
  readonly win?: string;
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
const isLinux = typeof navigator !== "undefined" && /Linux/.test(navigator.platform);
const isWindows = typeof navigator !== "undefined" && /Win/.test(navigator.platform);

export function platformKey(spec: PlatformKeySpec): string {
  if (isMac && spec.mac) return spec.mac;
  if (isLinux && spec.linux) return spec.linux;
  if (isWindows && spec.win) return spec.win;
  return spec.key;
}

export function normalizeKeyName(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower === "plus") return "+";
  if (lower === "esc") return "escape";
  if (lower === "space" || lower === "spacebar") return " ";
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

function formatKeyToken(key: string): string {
  if (key === " ") return "Space";
  if (key === "escape") return "Esc";
  if (key === "arrowup") return "↑";
  if (key === "arrowdown") return "↓";
  if (key === "arrowleft") return "←";
  if (key === "arrowright") return "→";
  if (key === "enter") return "Enter";
  if (key === "backspace") return "Backspace";
  if (key === "tab") return "Tab";
  if (key.length === 1) return key.toUpperCase();
  return key.charAt(0).toUpperCase() + key.slice(1);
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
      const hasPrimary = mods.has("mod") || mods.has("ctrlcmd");
      const meta = mods.has("cmd") || mods.has("meta") || (isMac && hasPrimary);
      const ctrl = mods.has("ctrl") || mods.has("control") || (!isMac && hasPrimary);
      return {
        ctrl,
        shift: mods.has("shift"),
        alt: mods.has("alt") || mods.has("option"),
        meta,
        key,
      };
    });
}

export function formatKeybindingParts(spec: string): readonly (readonly string[])[] {
  if (!spec.trim()) return [];
  return parseKeybinding(spec).map((p) => {
    const tokens: string[] = [];
    if (isMac) {
      if (p.ctrl) tokens.push("⌃");
      if (p.alt) tokens.push("⌥");
      if (p.shift) tokens.push("⇧");
      if (p.meta) tokens.push("⌘");
    } else {
      if (p.ctrl) tokens.push("Ctrl");
      if (p.alt) tokens.push("Alt");
      if (p.shift) tokens.push("Shift");
      if (p.meta) tokens.push("Meta");
    }
    tokens.push(formatKeyToken(p.key));
    return tokens;
  });
}

export function formatKeybinding(spec: string): string {
  if (!spec.trim()) return "";
  return formatKeybindingParts(spec)
    .map((tokens) => (isMac ? tokens.join("") : tokens.join("+")))
    .join(" ");
}

export function formatAriaKeyshortcuts(spec: string): string {
  if (!spec.trim()) return "";
  return parseKeybinding(spec)
    .map((p) => {
      const tokens: string[] = [];
      if (p.ctrl) tokens.push("Control");
      if (p.alt) tokens.push("Alt");
      if (p.shift) tokens.push("Shift");
      if (p.meta) tokens.push("Meta");
      tokens.push(p.key === " " ? "Space" : p.key.length === 1 ? p.key.toUpperCase() : p.key);
      return tokens.join("+");
    })
    .join(" ");
}

export function canonicalizeKeybinding(spec: string): string {
  return parseKeybinding(spec)
    .map((p) => {
      const tokens: string[] = [];
      if (p.ctrl) tokens.push("ctrl");
      if (p.alt) tokens.push("alt");
      if (p.shift) tokens.push("shift");
      if (p.meta) tokens.push("meta");
      tokens.push(p.key);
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

export function sameKeyChord(a: KeyChordPart, b: KeyChordPart): boolean {
  return (
    a.key === b.key &&
    a.ctrl === b.ctrl &&
    a.shift === b.shift &&
    a.alt === b.alt &&
    a.meta === b.meta
  );
}

const MODIFIER_KEYS = new Set(["control", "shift", "alt", "meta", "altgraph", "capslock", "os"]);

export function isModifierKey(key: string): boolean {
  return MODIFIER_KEYS.has(normalizeKeyName(key));
}

export function keybindingFromEvent(event: KeyboardEvent): string | undefined {
  const key = normalizeKeyName(event.key);
  if (
    event.isComposing || event.keyCode === 229 || !key || MODIFIER_KEYS.has(key) ||
    ["dead", "process", "unidentified"].includes(key)
  ) return undefined;
  const tokens: string[] = [];
  if (isMac ? event.metaKey : event.ctrlKey) tokens.push("mod");
  if (isMac && event.ctrlKey) tokens.push("ctrl");
  if (!isMac && event.metaKey) tokens.push("meta");
  if (event.altKey) tokens.push("alt");
  if (event.shiftKey) tokens.push("shift");
  tokens.push(key === " " ? "space" : key === "+" ? "plus" : key);
  return tokens.join("+");
}
