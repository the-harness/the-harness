const CHROME_SELECTOR = [
  ".md-code-head",
  ".md-table-actions",
  ".sr-only",
  "button",
  '[role="toolbar"]',
  '[aria-hidden="true"]',
].join(",");

/**
 * Sanitizes rich-text HTML on copy so dark-theme inline colors and UI chrome
 * (toolbars, buttons, hidden labels) are not pasted into external editors.
 */
export function handleSanitizedCopy(event: ClipboardEvent, root: HTMLElement | undefined): void {
  if (!root || !event.clipboardData) return;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;

  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return;

  const container = document.createElement("div");
  container.appendChild(range.cloneContents());

  for (const el of container.querySelectorAll(CHROME_SELECTOR)) {
    el.remove();
  }
  for (const el of container.querySelectorAll<HTMLElement>("*")) {
    el.removeAttribute("style");
    el.removeAttribute("class");
  }

  const plainText = selection.toString();
  if (!plainText) return;

  event.clipboardData.setData("text/plain", plainText);
  event.clipboardData.setData("text/html", container.innerHTML);
  event.preventDefault();
}
