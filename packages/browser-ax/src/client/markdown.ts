import type { MarkdownSnapshot, MarkdownSnapshotOptions } from "../contract.ts";

const STRIP_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "canvas",
  "iframe",
  "object",
  "embed",
  "audio",
  "video",
  "form",
  "dialog",
]);

const CHROME_TAGS = new Set(["nav", "footer", "aside"]);

const POSITIVE_HINT = /\b(article|content|entry|main|markdown|post|prose|readme|story|text|body)\b/i;
const NEGATIVE_HINT =
  /\b(ad|ads|advert|banner|breadcrumb|comment|cookie|footer|header|menu|modal|nav|navbar|pagination|popup|promo|related|share|sidebar|social|sponsor|subscribe|toc|toolbar|widget)\b/i;

function isHiddenLive(el: Element, win: Window): boolean {
  const htmlEl = el as HTMLElement;
  if (htmlEl.hidden || htmlEl.inert === true || el.getAttribute("aria-hidden") === "true") {
    return true;
  }
  try {
    const cs = win.getComputedStyle(el);
    if (
      cs.display === "none" ||
      cs.visibility === "hidden" ||
      cs.visibility === "collapse" ||
      Number(cs.opacity) === 0 ||
      cs.contentVisibility === "hidden"
    ) {
      return true;
    }
  } catch {
    // ignore cross-realm style errors
  }
  return false;
}

function clonePruned(source: Element, win: Window): Element {
  const clone = source.cloneNode(true) as Element;
  const liveNodes = source.querySelectorAll("*");
  const copyNodes = clone.querySelectorAll("*");
  for (let i = liveNodes.length - 1; i >= 0; i--) {
    const live = liveNodes[i];
    const copy = copyNodes[i];
    if (!live || !copy) continue;
    const tag = live.tagName.toLowerCase();
    if (STRIP_TAGS.has(tag) || isHiddenLive(live, win)) {
      copy.remove();
    }
  }
  return clone;
}

function textLen(el: Element): number {
  return (el.textContent ?? "").replace(/\s+/g, " ").trim().length;
}

function linkDensity(el: Element): number {
  const total = textLen(el);
  if (total === 0) return 1;
  let linkChars = 0;
  for (const a of el.querySelectorAll("a")) {
    linkChars += textLen(a);
  }
  return linkChars / total;
}

function scoreCandidate(el: Element): number {
  const tag = el.tagName.toLowerCase();
  const len = textLen(el);
  if (len < 120) return -1;

  let score = Math.min(len, 20_000) / 40;
  const paragraphs = el.querySelectorAll("p, pre, blockquote, li").length;
  score += Math.min(paragraphs, 80) * 6;

  if (tag === "article") score += 45;
  else if (tag === "main" || el.getAttribute("role") === "main") score += 35;

  const hint = `${el.id} ${typeof el.className === "string" ? el.className : ""}`;
  if (POSITIVE_HINT.test(hint)) score += 25;
  if (NEGATIVE_HINT.test(hint)) score -= 45;

  const density = linkDensity(el);
  if (density > 0.5) score *= 0.25;
  else if (density > 0.3) score *= 0.6;

  return score;
}

function pickMainContent(bodyClone: Element): Element {
  const semantic = bodyClone.querySelector("article, main, [role='main'], [role='article']");
  if (semantic && textLen(semantic) >= 250 && linkDensity(semantic) < 0.5) {
    return semantic;
  }

  let best: Element | null = null;
  let bestScore = 0;
  for (const el of bodyClone.querySelectorAll("article, main, section, div, [role='main']")) {
    const score = scoreCandidate(el);
    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }

  return best ?? bodyClone;
}

function pruneChrome(root: Element): void {
  const nodes = Array.from(root.querySelectorAll("*"));
  for (let i = nodes.length - 1; i >= 0; i--) {
    const el = nodes[i];
    if (!el || !el.isConnected) continue;
    const tag = el.tagName.toLowerCase();
    if (CHROME_TAGS.has(tag)) {
      el.remove();
      continue;
    }
    const role = (el.getAttribute("role") ?? "").toLowerCase();
    if (role === "navigation" || role === "banner" || role === "contentinfo" || role === "complementary") {
      el.remove();
      continue;
    }
    if (tag === "header" && !el.querySelector("h1")) {
      el.remove();
      continue;
    }
    if (tag === "button" || tag === "input" || tag === "select" || tag === "textarea") {
      el.remove();
      continue;
    }
    const hint = `${el.id} ${typeof el.className === "string" ? el.className : ""}`;
    if (NEGATIVE_HINT.test(hint) && !POSITIVE_HINT.test(hint) && textLen(el) < 1200) {
      el.remove();
    }
  }
}

function resolveUrl(raw: string | null, base: string, fromProxyUrl: (u: string) => string): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed || /^(javascript|data|vbscript):/i.test(trimmed)) return "";
  try {
    return fromProxyUrl(new URL(trimmed, base).href);
  } catch {
    return fromProxyUrl(trimmed);
  }
}

function escapeInlineCode(text: string): string {
  const ticks = text.match(/`+/g);
  const fence = ticks ? "`".repeat(Math.max(...ticks.map((t) => t.length)) + 1) : "`";
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

function renderTable(table: Element, base: string, fromProxyUrl: (u: string) => string): string {
  const rows: string[][] = [];
  for (const tr of table.querySelectorAll("tr")) {
    if (tr.closest("table") !== table) continue;
    const cells: string[] = [];
    for (const cell of tr.children) {
      const tag = cell.tagName.toLowerCase();
      if (tag !== "th" && tag !== "td") continue;
      const content = renderChildren(cell, base, fromProxyUrl, 0)
        .replace(/\s+/g, " ")
        .trim()
        .replace(/\|/g, "\\|");
      cells.push(content);
    }
    if (cells.length > 0) rows.push(cells);
  }
  if (rows.length === 0) return "";
  const colCount = Math.max(...rows.map((r) => r.length));
  const normalize = (r: string[]) => {
    const padded = r.slice();
    while (padded.length < colCount) padded.push("");
    return `| ${padded.join(" | ")} |`;
  };
  const header = normalize(rows[0]!);
  const sep = `| ${Array(colCount).fill("---").join(" | ")} |`;
  const body = rows.slice(1).map(normalize);
  return `\n\n${[header, sep, ...body].join("\n")}\n\n`;
}

function renderList(
  list: Element,
  ordered: boolean,
  base: string,
  fromProxyUrl: (u: string) => string,
  indent: number,
): string {
  const items: string[] = [];
  let index = Number(list.getAttribute("start") || "1");
  if (!Number.isFinite(index)) index = 1;
  const prefixPad = "  ".repeat(indent);

  for (const child of list.children) {
    if (child.tagName.toLowerCase() !== "li") continue;
    const raw = renderChildren(child, base, fromProxyUrl, indent + 1).trim();
    if (!raw) continue;
    const marker = ordered ? `${index++}. ` : "- ";
    const lines = raw.split("\n");
    const first = `${prefixPad}${marker}${lines[0]}`;
    const rest = lines
      .slice(1)
      .map((line) => (line.trim() ? `${prefixPad}  ${line}` : ""))
      .join("\n");
    items.push(rest ? `${first}\n${rest}` : first);
  }
  if (items.length === 0) return "";
  const joined = items.join("\n");
  return indent === 0 ? `\n\n${joined}\n\n` : `\n${joined}`;
}

function renderNode(
  node: Node,
  base: string,
  fromProxyUrl: (u: string) => string,
  listDepth: number,
): string {
  if (node.nodeType === 3) {
    return (node.nodeValue ?? "").replace(/\s+/g, " ");
  }
  if (node.nodeType !== 1) return "";
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (STRIP_TAGS.has(tag)) return "";

  switch (tag) {
    case "br":
      return "\n";
    case "hr":
      return "\n\n---\n\n";
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6": {
      const level = Number(tag[1]);
      const text = renderChildren(el, base, fromProxyUrl, listDepth).replace(/\s+/g, " ").trim();
      return text ? `\n\n${"#".repeat(level)} ${text}\n\n` : "";
    }
    case "p": {
      const text = renderChildren(el, base, fromProxyUrl, listDepth).trim();
      return text ? `\n\n${text}\n\n` : "";
    }
    case "blockquote": {
      const text = renderChildren(el, base, fromProxyUrl, listDepth).trim();
      if (!text) return "";
      const quoted = text
        .split("\n")
        .map((line) => (line.trim() ? `> ${line}` : ">"))
        .join("\n");
      return `\n\n${quoted}\n\n`;
    }
    case "pre": {
      const codeEl = el.querySelector("code");
      const raw = (codeEl ?? el).textContent ?? "";
      const className = codeEl?.className ?? el.className ?? "";
      const langMatch = typeof className === "string" ? /\blanguage-([a-z0-9_+-]+)/i.exec(className) : null;
      const lang = langMatch ? langMatch[1] : "";
      const body = raw.replace(/^\n+|\n+$/g, "");
      if (!body) return "";
      return `\n\n\`\`\`${lang}\n${body}\n\`\`\`\n\n`;
    }
    case "code": {
      const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
      return text ? escapeInlineCode(text) : "";
    }
    case "strong":
    case "b": {
      const text = renderChildren(el, base, fromProxyUrl, listDepth).trim();
      return text ? `**${text}**` : "";
    }
    case "em":
    case "i": {
      const text = renderChildren(el, base, fromProxyUrl, listDepth).trim();
      return text ? `*${text}*` : "";
    }
    case "del":
    case "s": {
      const text = renderChildren(el, base, fromProxyUrl, listDepth).trim();
      return text ? `~~${text}~~` : "";
    }
    case "a": {
      const label = renderChildren(el, base, fromProxyUrl, listDepth).replace(/\s+/g, " ").trim();
      const href = resolveUrl(el.getAttribute("href"), base, fromProxyUrl);
      if (!label) return "";
      if (!href) return label;
      return `[${label}](${href})`;
    }
    case "img": {
      const alt = (el.getAttribute("alt") ?? "").replace(/\s+/g, " ").trim();
      const src = resolveUrl(el.getAttribute("src"), base, fromProxyUrl);
      if (!alt || !src) return "";
      return `![${alt}](${src})`;
    }
    case "ul":
      return renderList(el, false, base, fromProxyUrl, listDepth);
    case "ol":
      return renderList(el, true, base, fromProxyUrl, listDepth);
    case "table":
      return renderTable(el, base, fromProxyUrl);
    case "div":
    case "section":
    case "article":
    case "main":
    case "header":
    case "figure":
    case "figcaption":
    case "dl":
    case "dt":
    case "dd": {
      const text = renderChildren(el, base, fromProxyUrl, listDepth).trim();
      return text ? `\n\n${text}\n\n` : "";
    }
    default:
      return renderChildren(el, base, fromProxyUrl, listDepth);
  }
}

function renderChildren(
  el: Element,
  base: string,
  fromProxyUrl: (u: string) => string,
  listDepth: number,
): string {
  let out = "";
  for (let i = 0; i < el.childNodes.length; i++) {
    const child = el.childNodes[i];
    if (child) out += renderNode(child, base, fromProxyUrl, listDepth);
  }
  return out;
}

function normalizeMarkdown(raw: string): string {
  return raw
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function extractMarkdownFromDocument(
  doc: Document,
  options: MarkdownSnapshotOptions & {
    readonly rootElement?: Element | null;
    readonly fromProxyUrl?: (u: string) => string;
  } = {},
): MarkdownSnapshot {
  const start = performance.now();
  const win = doc.defaultView || window;
  const fromProxyUrl = options.fromProxyUrl ?? ((u: string) => u);
  const url = fromProxyUrl(win.location.href);
  const title = doc.title || "";
  const maxChars = Math.min(Math.max(options.maxChars ?? 40_000, 500), 200_000);

  const source = options.rootElement ?? doc.body ?? doc.documentElement;
  let markdown = "";

  if (source) {
    const pruned = clonePruned(source, win);
    const target = options.rootElement ? pruned : pickMainContent(pruned);
    if (!options.rootElement) {
      pruneChrome(target);
    }
    markdown = normalizeMarkdown(renderNode(target, win.location.href, fromProxyUrl, 0));

    if (!markdown && !options.rootElement) {
      markdown = normalizeMarkdown((pruned.textContent ?? "").replace(/\s+\n/g, "\n"));
    }
  }

  const charCount = markdown.length;
  let truncated = false;
  if (markdown.length > maxChars) {
    const cutAt = markdown.lastIndexOf("\n", maxChars);
    markdown = markdown.slice(0, cutAt > maxChars * 0.5 ? cutAt : maxChars).trimEnd() + "\n…";
    truncated = true;
  }

  return {
    url,
    title,
    markdown,
    truncated,
    charCount,
    durationMs: Math.round((performance.now() - start) * 100) / 100,
  };
}
