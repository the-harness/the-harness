import type { AXNode, AXTreeSnapshot } from "@harness/browser-ax";
import type { BrowserDialogEvent } from "@harness/browser";

export interface FormatAXSnapshotContext {
  readonly tabId: string;
  readonly url: string;
  readonly title: string;
  readonly dialogs?: readonly BrowserDialogEvent[];
  readonly interactiveOnly?: boolean;
  readonly preview?: boolean;
  readonly query?: string;
  readonly offset?: number;
  readonly maxChars?: number;
}

function escapeInline(value: string): string {
  return value.replace(/\s+/g, " ").trim().replace(/"/g, '\\"');
}

function formatAttrs(node: AXNode): string {
  const parts: string[] = [];
  if (node.inputType) parts.push(`type=${node.inputType}`);
  if (node.level !== undefined) parts.push(`level=${node.level}`);
  if (node.value !== undefined && node.value !== "")
    parts.push(`value=${JSON.stringify(node.value)}`);
  if (node.placeholder) parts.push(`placeholder="${escapeInline(node.placeholder)}"`);
  if (node.href) parts.push(`href="${escapeInline(node.href)}"`);
  if (node.description) parts.push(`desc="${escapeInline(node.description)}"`);
  if (node.disabled) parts.push("disabled");
  if (node.checked !== undefined) parts.push(`checked=${node.checked}`);
  if (node.expanded !== undefined) parts.push(`expanded=${node.expanded}`);
  if (node.selected) parts.push("selected");
  if (node.pressed !== undefined) parts.push(`pressed=${node.pressed}`);
  if (node.required) parts.push("required");
  if (node.readonly) parts.push("readonly");
  if (node.invalid) parts.push(`invalid=${node.invalid}`);
  if (node.current) parts.push(`current=${node.current}`);
  if (node.modal) parts.push("modal");
  if (node.activeDescendant) parts.push("active");
  if (node.focused) parts.push("focused");
  return parts.length > 0 ? ` ${parts.join(" ")}` : "";
}

function hasControls(nodes: readonly AXNode[]): boolean {
  return nodes.some((node) => node.interactive || (node.children && hasControls(node.children)));
}

function* rows(nodes: readonly AXNode[], interactiveOnly: boolean, depth = 0): Generator<string> {
  for (const node of nodes) {
    const feedback = node.role === "status" || node.role === "alert" || node.role === "alertdialog";
    const show =
      !interactiveOnly ||
      node.interactive ||
      node.focused ||
      node.modal ||
      feedback ||
      node.role === "dialog" ||
      node.role === "iframe";
    if (show) {
      const ref = node.ref ? `[${node.ref}] ` : "";
      const name = node.name ? ` "${escapeInline(node.name)}"` : "";
      yield `${"  ".repeat(Math.min(depth, 12))}${ref}${node.role}${name}${formatAttrs(node)}`;
    }
    if (node.children) {
      // Editable regions expose their contents as children instead of a form control value.
      const controlsOnly = interactiveOnly && !feedback && node.role !== "textbox";
      yield* rows(node.children, controlsOnly, depth + Number(show));
    }
  }
}

function excerpt(text: string, limit: number, at = 0): string {
  if (text.length <= limit) return text;
  if (at < limit - 200) return text.slice(0, limit - 1) + "…";
  const start = Math.max(80, at - 80);
  return text.slice(0, 76) + " … " + text.slice(start, start + limit - 80) + "…";
}

export function formatAXSnapshot(tree: AXTreeSnapshot, ctx: FormatAXSnapshotContext): string {
  const { viewport, truncated } = tree.meta;
  const lines = [
    ctx.preview
      ? ""
      : `Tab: ${ctx.tabId} | Title: ${excerpt(escapeInline(tree.meta.title || ctx.title || "(untitled)"), 180)} | URL: ${excerpt(escapeInline(tree.meta.url || ctx.url), 512)}`,
  ];
  if (viewport) {
    lines.push(
      `Viewport: ${viewport.width}x${viewport.height} | Scroll Y: ${viewport.scrollY} | Page height: ${viewport.pageHeight}`,
    );
  }
  const dialog = ctx.dialogs?.[0];
  if (dialog)
    lines.push(`Last dialog (${dialog.type}): ${excerpt(escapeInline(dialog.message), 300)}`);
  if (tree.meta.waitTimedOut) lines.push("Timed out waiting for text. Current page follows.");
  if (truncated) lines.push("Capture stopped at maxNodes. Increase maxNodes to inspect more.");
  const query = ctx.query && escapeInline(ctx.query).toLowerCase();
  const offset = ctx.offset ?? 0;
  let remaining = ctx.maxChars ?? 12_000;
  let index = 0;
  let shown = 0;
  const interactiveOnly = ctx.interactiveOnly ?? Boolean(ctx.preview && hasControls(tree.children));
  for (const row of rows(tree.children, interactiveOnly)) {
    const match = query ? row.toLowerCase().indexOf(query) : 0;
    if (match < 0) continue;
    if (index++ < offset) continue;
    const line = excerpt(row, Math.min(ctx.maxChars ?? 12_000, 1500), match);
    if (shown && line.length + 1 > remaining) {
      const filters = ctx.preview && interactiveOnly ? "interactiveOnly=true" : "the same filters";
      lines.push(`… More rows. Use browser_observe with ${filters} and offset=${offset + shown}.`);
      break;
    }
    lines.push(line);
    remaining -= line.length + 1;
    shown++;
  }
  if (!shown) {
    lines.push(
      offset
        ? "No more rows at this offset."
        : query
          ? "No matching rows."
          : ctx.interactiveOnly
            ? "No controls found. Try interactiveOnly=false."
            : "No accessible content. Try mode=screenshot.",
    );
  }
  return lines.join("\n");
}
