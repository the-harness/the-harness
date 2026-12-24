/*
 * UI reference skill: vscode-ui
 * Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
 * Reference components: TreeView
 * Adaptation: Platform-specific list commands and context menu shortcuts.
 */
/* Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. */

export function isContextMenuKey(event: KeyboardEvent): boolean {
  if (event.isComposing || event.keyCode === 229) return false;
  if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) return true;
  const agent = navigator.userAgent;
  // WebKit uses 93 for the right Command key on macOS.
  const macMeta =
    agent.includes("Macintosh") && agent.includes("AppleWebKit") && !agent.includes("Firefox");
  return (event.keyCode === 93 && !macMeta) || (event.shiftKey && event.keyCode === 121);
}

export function hasSelectionModifier(event: MouseEvent | KeyboardEvent) {
  return navigator.platform.includes("Mac") ? event.metaKey : event.ctrlKey;
}

export function treeKey(event: KeyboardEvent, multiple: boolean) {
  const { key, shiftKey, altKey, metaKey, ctrlKey } = event;
  const mac = navigator.platform.includes("Mac");
  if (ctrlKey && metaKey) return;
  if (hasSelectionModifier(event)) {
    if (altKey) return;
    if (shiftKey) {
      if (mac && key === "ArrowUp") return "CollapseAll";
      if (multiple && key === "Enter") return "ToggleSelection";
      return;
    }
    if (key === "ArrowLeft") return "CollapseAll";
    if (multiple && key.toLowerCase() === "a") return "SelectAll";
    if (key === "ArrowUp") return mac ? "ArrowLeft" : "ScrollUp";
    if (key === "ArrowDown") return mac ? "Enter" : "ScrollDown";
    return;
  }
  if (mac && ctrlKey && !shiftKey && (key === "n" || key === "p")) {
    return key === "n" ? "ArrowDown" : "ArrowUp";
  }
  if (metaKey || ctrlKey) return;
  if (altKey && !["ArrowUp", "ArrowDown", "Home", "End", " "].includes(key)) return;
  return key;
}

export function isFindKey(event: KeyboardEvent) {
  if (event.shiftKey || event.isComposing || event.keyCode === 229) return false;
  if (event.key === "F3") return !event.ctrlKey && !event.metaKey && !event.altKey;
  return hasSelectionModifier(event) && event.altKey && (event.code === "KeyF" || event.key.toLowerCase() === "f");
}
