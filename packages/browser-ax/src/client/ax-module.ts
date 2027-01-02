import { computeAccessibleDescription, computeAccessibleName } from "dom-accessibility-api";
import { roles as ariaRoles } from "aria-query";
import type {
  AXAction,
  AXActionResult,
  AXElementDescriptor,
  AXNode,
  AXSnapshotOptions,
  AXTreeSnapshot,
  HiddenReason,
  KeyModifiers,
  MarkdownSnapshot,
  MarkdownSnapshotOptions,
  MouseButton,
  UploadFilePayload,
} from "../contract.ts";
import { extractMarkdownFromDocument } from "./markdown.ts";

interface HarnessProxyRuntime {
  readonly closedShadowRoots?: WeakMap<Element, ShadowRoot>;
  readonly markSyntheticEvent?: <T extends Event>(ev: T) => T;
  readonly runAsAgentAction?: <T>(fn: () => T) => T;
  readonly fromProxyUrl?: (url: string) => string;
  readonly toProxyUrl?: (url: string) => string;
  readonly registerModule?: (id: string, api: unknown) => void;
  readonly requestChildFrameAX?: (
    childWin: Window,
    opts?: {
      readonly depth: number;
      readonly maxNodes: number;
      readonly timeoutMs: number;
      readonly frameId: string;
    },
  ) => Promise<AXTreeSnapshot | null>;
}

declare const __harnessPrivateRuntime: HarnessProxyRuntime | undefined;

interface MutableAXNode {
  role: string;
  ref?: string;
  interactive?: boolean;
  inputType?: string;
  name?: string;
  description?: string;
  value?: string;
  placeholder?: string;
  href?: string;
  level?: number;
  disabled?: boolean;
  checked?: boolean | "mixed";
  expanded?: boolean;
  selected?: boolean;
  pressed?: boolean | "mixed";
  required?: boolean;
  readonly?: boolean;
  invalid?: boolean | string;
  current?: string;
  modal?: boolean;
  focused?: boolean;
  activeDescendant?: boolean;
  activeDescendantId?: string;
  children?: MutableAXNode[];
}

interface RefEntry {
  readonly weakRef: WeakRef<Element>;
  readonly role: string;
  readonly name: string;
  readonly epoch: number;
}

interface BuildOptions extends AXSnapshotOptions {
  readonly refOffset?: number;
  readonly closedShadowRoots?: WeakMap<Element, ShadowRoot> | null;
  readonly fromProxyUrl?: (url: string) => string;
  readonly requestChildFrameAX?: HarnessProxyRuntime["requestChildFrameAX"] | null;
  readonly depth?: number;
}

interface ActionBridges {
  readonly sendToChildFrame?: (childWin: Window, params: Record<string, unknown>) => Promise<AXActionResult>;
  readonly getClosedShadowRoot?: (el: Element) => ShadowRoot | undefined;
  readonly markSyntheticEvent?: (ev: Event) => void;
}

const SKIP_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "head",
  "meta",
  "link",
  "title",
  "base",
  "br",
  "wbr",
  "source",
  "track",
  "param",
  "defs",
  "clippath",
  "mask",
  "lineargradient",
  "radialgradient",
  "stop",
  "filter",
  "metadata",
  "desc",
  "symbol",
  "marker",
  "pattern",
]);

const SVG_SHAPE_TAGS = new Set([
  "path",
  "circle",
  "rect",
  "line",
  "polyline",
  "polygon",
  "ellipse",
  "use",
  "g",
]);

const DECORATIVE_OR_INLINE_TAGS = new Set([
  "svg",
  "path",
  "use",
  "g",
  "circle",
  "rect",
  "line",
  "polyline",
  "polygon",
  "ellipse",
  "defs",
  "clippath",
  "mask",
  "lineargradient",
  "radialgradient",
  "stop",
  "filter",
  "symbol",
  "span",
  "code",
  "em",
  "strong",
  "b",
  "i",
  "small",
  "kbd",
  "mark",
  "abbr",
  "br",
  "wbr",
  "sub",
  "sup",
  "u",
  "s",
  "del",
  "ins",
  "time",
  "var",
  "samp",
  "cite",
  "q",
  "bdi",
  "bdo",
  "data",
]);

const SECTIONING_TAGS = new Set(["article", "aside", "main", "nav", "section"]);

const NAME_FROM_CONTENT_LEAF_ROLES = new Set([
  "button",
  "link",
  "heading",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "checkbox",
  "radio",
  "switch",
  "treeitem",
]);

const AUTHOR_ONLY_CONTAINER_ROLES = new Set([
  "list",
  "listitem",
  "table",
  "row",
  "rowgroup",
  "main",
  "navigation",
  "region",
  "article",
  "section",
  "generic",
  "group",
  "form",
  "banner",
  "contentinfo",
  "complementary",
  "definition",
  "term",
  "figure",
  "math",
  "search",
  "status",
  "meter",
  "progressbar",
  "dialog",
  "alertdialog",
  "document",
  "application",
  "feed",
  "grid",
  "treegrid",
  "tree",
  "menu",
  "menubar",
  "tablist",
  "toolbar",
  "radiogroup",
  "listbox",
]);

const NAME_FROM_CONTENTS_ROLES = new Set<string>();
for (const [roleName, def] of ariaRoles.entries()) {
  if (
    !def.abstract &&
    Array.isArray(def.nameFrom) &&
    def.nameFrom.includes("contents") &&
    !AUTHOR_ONLY_CONTAINER_ROLES.has(roleName)
  ) {
    NAME_FROM_CONTENTS_ROLES.add(roleName);
  }
}

const LABELLED_CONTROL_ROLES = new Set([
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "checkbox",
  "radio",
  "slider",
  "spinbutton",
  "switch",
  "img",
  "iframe",
  "button",
]);

const GENERIC_ROLES = new Set(["generic", "none", "presentation", ""]);

const CONTROL_ROLES = new Set([
  "button",
  "checkbox",
  "combobox",
  "gridcell",
  "link",
  "listbox",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "scrollbar",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
  "treeitem",
]);

const NATIVELY_FOCUSABLE_TAGS = new Set([
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "iframe",
]);

const PRESSABLE_ROLES = new Set([
  "button",
  "link",
  "clickable",
  "menuitem",
  "tab",
  "treeitem",
]);

const PROBE_POINTS: ReadonlyArray<readonly [number, number]> = [
  [0.5, 0.5],
  [0.3, 0.5],
  [0.7, 0.5],
  [0.5, 0.3],
  [0.5, 0.7],
  [0.2, 0.2],
  [0.8, 0.8],
  [0.2, 0.8],
];

let snapshotEpoch = 0;
let nextRef = 0;
const elementRefs = new WeakMap<Element, string>();
let refRegistry = new Map<string, RefEntry>();
let childFrameRegistry = new Map<string, WeakRef<HTMLIFrameElement>>();
const injectedPrivateRuntime: HarnessProxyRuntime | undefined =
  typeof __harnessPrivateRuntime !== "undefined" ? __harnessPrivateRuntime : undefined;

function getProxyRuntime(_win: Window): HarnessProxyRuntime | undefined {
  return injectedPrivateRuntime;
}

function getElementByRef(ref: string): Element | null {
  const entry = refRegistry.get(ref);
  if (!entry) return null;
  const el = entry.weakRef.deref();
  return el && el.isConnected ? el : null;
}

type ResolvedRef =
  | { readonly ok: true; readonly el: Element; readonly entry: RefEntry; readonly recoveredRef?: string }
  | {
      readonly ok: false;
      readonly error: "STALE_REF" | "AMBIGUOUS";
      readonly message: string;
      readonly hiddenReason?: HiddenReason;
    };

async function resolveRefWithRecovery(ref: string, allowRecovery = true): Promise<ResolvedRef> {
  const entry = refRegistry.get(ref);
  if (!entry) {
    return {
      ok: false,
      error: "STALE_REF",
      message: `Ref ${ref} is not in the latest snapshot of this tab; observe again.`,
    };
  }
  const el = entry.weakRef.deref();
  if (el && el.isConnected) {
    return { ok: true, el, entry };
  }
  if (allowRecovery && entry.role && entry.name.trim().length > 0) {
    await buildAXTree(document, { maxNodes: 15000 });
    const matches: Array<readonly [string, RefEntry, Element]> = [];
    for (const [candidateRef, candidateEntry] of refRegistry.entries()) {
      if (candidateEntry.role === entry.role && candidateEntry.name === entry.name) {
        const candidateEl = candidateEntry.weakRef.deref();
        if (candidateEl && candidateEl.isConnected) {
          matches.push([candidateRef, candidateEntry, candidateEl]);
        }
      }
    }
    if (matches.length === 1) {
      const [matchedRef, matchedEntry, matchedEl] = matches[0]!;
      return { ok: true, el: matchedEl, entry: matchedEntry, recoveredRef: matchedRef };
    }
    if (matches.length > 1) {
      return {
        ok: false,
        error: "AMBIGUOUS",
        message: `Ref ${ref} (${entry.role} "${entry.name}") was replaced and ${matches.length} elements now match it; observe again and pick one.`,
      };
    }
  }
  return {
    ok: false,
    error: "STALE_REF",
    hiddenReason: "detached",
    message: `Ref ${ref} (${entry.role} "${entry.name}") is detached or no longer on the page; observe again.`,
  };
}

async function resolveElementByRef(ref: string): Promise<Element | null> {
  const res = await resolveRefWithRecovery(ref, true);
  return res.ok ? res.el : null;
}

function isInsideSectioning(el: Element): boolean {
  let cur = el.parentElement;
  while (cur) {
    if (SECTIONING_TAGS.has(cur.tagName.toLowerCase())) return true;
    cur = cur.parentElement;
  }
  return false;
}

function isInsideGrid(el: Element): boolean {
  let cur = el.parentElement;
  let hops = 0;
  while (cur && hops < 5) {
    const r = cur.getAttribute("role");
    if (r === "grid" || r === "treegrid") return true;
    if (cur.tagName.toLowerCase() === "table") return false;
    cur = cur.parentElement;
    hops++;
  }
  return false;
}

function isFocusableElement(el: Element, tag: string): boolean {
  const htmlEl = el as HTMLElement & { disabled?: boolean };
  if (NATIVELY_FOCUSABLE_TAGS.has(tag) && !htmlEl.disabled) return true;
  if ((tag === "a" || tag === "area") && el.hasAttribute("href")) return true;
  if (htmlEl.isContentEditable && !htmlEl.parentElement?.isContentEditable) return true;
  const tabIndexAttr = el.getAttribute("tabindex");
  if (tabIndexAttr !== null && tabIndexAttr !== "" && !Number.isNaN(Number(tabIndexAttr))) {
    return Number(tabIndexAttr) >= 0;
  }
  return false;
}

function getExplicitRole(el: Element): string | null {
  const raw = el.getAttribute("role");
  if (!raw) return null;
  for (const token of raw.trim().toLowerCase().split(/\s+/)) {
    if (token === "none" || token === "presentation") return "presentation";
    if (ariaRoles.has(token as never)) {
      const def = ariaRoles.get(token as never);
      if (def && !def.abstract) return token;
    }
  }
  return null;
}

function getImplicitRole(el: Element, tag: string): string | null {
  switch (tag) {
    case "a":
    case "area":
      return el.hasAttribute("href") ? "link" : null;
    case "article":
      return "article";
    case "aside":
      return "complementary";
    case "button":
      return "button";
    case "datalist":
      return "listbox";
    case "dd":
      return "definition";
    case "details":
      return "group";
    case "dialog":
      return "dialog";
    case "dt":
      return "term";
    case "fieldset":
      return "group";
    case "figure":
      return "figure";
    case "footer":
      return isInsideSectioning(el) ? null : "contentinfo";
    case "form":
      return el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby") || el.hasAttribute("name")
        ? "form"
        : null;
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      return "heading";
    case "header":
      return isInsideSectioning(el) ? null : "banner";
    case "hr":
      return "separator";
    case "img": {
      const alt = el.getAttribute("alt");
      if (alt === "" && !el.hasAttribute("aria-label") && !el.hasAttribute("aria-labelledby")) {
        return "presentation";
      }
      return "img";
    }
    case "input": {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      switch (type) {
        case "hidden":
          return null;
        case "button":
        case "image":
        case "reset":
        case "submit":
        case "file":
          return "button";
        case "checkbox":
          return "checkbox";
        case "radio":
          return "radio";
        case "range":
          return "slider";
        case "number":
          return "spinbutton";
        case "search":
          return el.hasAttribute("list") ? "combobox" : "searchbox";
        case "email":
        case "tel":
        case "text":
        case "url":
        case "password":
          return el.hasAttribute("list") ? "combobox" : "textbox";
        default:
          return "textbox";
      }
    }
    case "li":
      return "listitem";
    case "main":
      return "main";
    case "math":
      return "math";
    case "menu":
    case "ol":
    case "ul":
      return "list";
    case "meter":
      return "meter";
    case "nav":
      return "navigation";
    case "optgroup":
      return "group";
    case "option":
      return "option";
    case "output":
      return "status";
    case "progress":
      return "progressbar";
    case "search":
      return "search";
    case "section":
      return el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby") ? "region" : null;
    case "select": {
      const multiple = el.hasAttribute("multiple");
      const size = Number(el.getAttribute("size") || "1");
      return multiple || size > 1 ? "listbox" : "combobox";
    }
    case "summary":
      return "button";
    case "svg": {
      if (el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby")) return "img";
      for (let i = 0; i < el.children.length; i++) {
        if (el.children[i]?.tagName.toLowerCase() === "title") return "img";
      }
      return null;
    }
    case "table":
      return "table";
    case "tbody":
    case "thead":
    case "tfoot":
      return "rowgroup";
    case "td":
      return isInsideGrid(el) ? "gridcell" : "cell";
    case "textarea":
      return "textbox";
    case "th": {
      const scope = (el.getAttribute("scope") || "").toLowerCase();
      return scope === "row" || scope === "rowgroup" ? "rowheader" : "columnheader";
    }
    case "tr":
      return "row";
    case "iframe":
      return "iframe";
    default: {
      const htmlEl = el as HTMLElement;
      if (htmlEl.isContentEditable && !(htmlEl.parentElement && htmlEl.parentElement.isContentEditable)) {
        return "textbox";
      }
      return null;
    }
  }
}

type VisibilityState = "visible" | "self-only" | "prune";

function getVisibilityState(el: Element, win: Window, tag: string): VisibilityState {
  const htmlEl = el as HTMLElement;
  if (htmlEl.hidden || htmlEl.inert === true) return "prune";
  if (el.getAttribute("aria-hidden") === "true") return "prune";
  if (tag === "input" && (el.getAttribute("type") || "").toLowerCase() === "hidden") {
    return "prune";
  }

  const checkVis = (
    el as Element & {
      checkVisibility?: (opts?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean }) => boolean;
    }
  ).checkVisibility;
  if (typeof checkVis === "function") {
    try {
      if (checkVis.call(el, { checkOpacity: false, checkVisibilityCSS: true })) {
        return "visible";
      }
    } catch {
      // fall through to getComputedStyle
    }
  }

  try {
    const style = win.getComputedStyle(el);
    if (!style) return "visible";
    if (style.display === "none" || style.contentVisibility === "hidden") return "prune";
    if (style.visibility === "hidden" || style.visibility === "collapse") return "self-only";
  } catch {
    // detached or cross-realm element
  }
  return "visible";
}

function getDeepActiveElement(
  root: Document | ShadowRoot,
  closedShadowRoots: WeakMap<Element, ShadowRoot> | null,
): Element | null {
  let active = root.activeElement;
  let guard = 0;
  while (active && guard < 20) {
    const shadow = active.shadowRoot || (closedShadowRoots && closedShadowRoots.get(active));
    if (shadow && shadow.activeElement && shadow.activeElement !== active) {
      active = shadow.activeElement;
      guard++;
    } else {
      break;
    }
  }
  return active || null;
}

function resolveActiveDescendant(activeEl: Element | null): Element | null {
  if (!activeEl) return null;
  const id = activeEl.getAttribute("aria-activedescendant");
  if (!id) return null;
  try {
    const root = activeEl.getRootNode() as Document | ShadowRoot;
    if (root && typeof root.getElementById === "function") {
      return root.getElementById(id);
    }
    return activeEl.ownerDocument?.getElementById(id) ?? null;
  } catch {
    return null;
  }
}

function boolAttr(el: Element, attr: string): boolean | undefined {
  const v = el.getAttribute(attr);
  if (v === "true") return true;
  if (v === "false") return false;
  return undefined;
}

function collectStatesAndProps(
  el: Element,
  role: string,
  tag: string,
  fromProxyUrl: (u: string) => string,
  activeEl: Element | null,
  activeDescendantEl: Element | null,
): Partial<MutableAXNode> {
  const props: Partial<MutableAXNode> = {};

  if (el === activeEl) props.focused = true;
  if (el === activeDescendantEl) props.activeDescendant = true;
  const activeDescId = el.getAttribute("aria-activedescendant");
  if (activeDescId) props.activeDescendantId = activeDescId;

  if (role === "heading") {
    const ariaLevel = el.getAttribute("aria-level");
    if (ariaLevel && !Number.isNaN(Number(ariaLevel))) {
      props.level = Number(ariaLevel);
    } else if (tag.length === 2 && tag[0] === "h" && tag[1]! >= "1" && tag[1]! <= "6") {
      props.level = Number(tag[1]);
    }
  }

  const formEl = el as HTMLInputElement &
    HTMLSelectElement &
    HTMLTextAreaElement &
    HTMLDialogElement;
  if (
    formEl.disabled === true ||
    el.matches(":disabled") ||
    el.getAttribute("aria-disabled") === "true"
  ) {
    props.disabled = true;
  }

  const ariaChecked = el.getAttribute("aria-checked");
  if (ariaChecked === "true" || ariaChecked === "false" || ariaChecked === "mixed") {
    props.checked = ariaChecked === "mixed" ? "mixed" : ariaChecked === "true";
  } else if (tag === "input") {
    const inputEl = el as HTMLInputElement;
    if (inputEl.type === "checkbox" || inputEl.type === "radio") {
      props.checked = inputEl.indeterminate ? "mixed" : Boolean(inputEl.checked);
    }
  }

  const expanded = boolAttr(el, "aria-expanded");
  if (expanded !== undefined) {
    props.expanded = expanded;
  } else if (tag === "summary" && el.parentElement && el.parentElement.tagName.toLowerCase() === "details") {
    props.expanded = Boolean((el.parentElement as HTMLDetailsElement).open);
  }

  const selected = boolAttr(el, "aria-selected");
  if (selected !== undefined) {
    props.selected = selected;
  } else if (tag === "option" && (el as HTMLOptionElement).selected) {
    props.selected = true;
  }

  const ariaPressed = el.getAttribute("aria-pressed");
  if (ariaPressed === "true" || ariaPressed === "false" || ariaPressed === "mixed") {
    props.pressed = ariaPressed === "mixed" ? "mixed" : ariaPressed === "true";
  }

  if (formEl.required === true || el.getAttribute("aria-required") === "true") props.required = true;
  if (formEl.readOnly === true || el.getAttribute("aria-readonly") === "true") props.readonly = true;
  const ariaInvalid = el.getAttribute("aria-invalid");
  if (ariaInvalid && ariaInvalid !== "false") props.invalid = ariaInvalid === "true" ? true : ariaInvalid;

  const ariaCurrent = el.getAttribute("aria-current");
  if (ariaCurrent && ariaCurrent !== "false") props.current = ariaCurrent;

  if (el.getAttribute("aria-modal") === "true" || (tag === "dialog" && formEl.open)) {
    props.modal = true;
  }

  if (tag === "input" || tag === "textarea") {
    const type = (formEl.type || "text").toLowerCase();
    if (tag === "input" && type !== "text") props.inputType = type;
    if (
      type !== "checkbox" &&
      type !== "radio" &&
      type !== "button" &&
      type !== "submit" &&
      type !== "reset"
    ) {
      if (type === "password") {
        if (formEl.value) props.value = "••••";
      } else if (formEl.value !== undefined && formEl.value !== "") {
        props.value = String(formEl.value);
      }
      if (formEl.placeholder) props.placeholder = formEl.placeholder;
    }
  } else if (tag === "select") {
    if (formEl.selectedOptions.length) {
      props.value = Array.from(formEl.selectedOptions, (opt) => opt.label.trim() || opt.value).join(
        ", ",
      );
    }
  } else if (el.hasAttribute("aria-valuetext")) {
    props.value = el.getAttribute("aria-valuetext") ?? undefined;
  } else if (el.hasAttribute("aria-valuenow")) {
    props.value = el.getAttribute("aria-valuenow") ?? undefined;
  }

  if (role === "link" && el.hasAttribute("href")) {
    const linkHref = (el as unknown as { href?: string | { baseVal?: string } }).href;
    let rawHref: string | null = null;
    if (typeof linkHref === "string") {
      rawHref = linkHref;
    } else if (linkHref && typeof linkHref.baseVal === "string") {
      rawHref = linkHref.baseVal;
    } else {
      rawHref = el.getAttribute("href");
    }
    if (typeof rawHref === "string" && rawHref) {
      props.href = String(fromProxyUrl(rawHref));
    }
  }

  return props;
}

function getChildNodeList(
  el: Element,
  tag: string,
  closedShadowRoots: WeakMap<Element, ShadowRoot> | null,
): ArrayLike<Node> {
  const shadow = el.shadowRoot || (closedShadowRoots && closedShadowRoots.get(el));
  if (shadow) return shadow.childNodes;
  if (tag === "slot" && typeof (el as HTMLSlotElement).assignedNodes === "function") {
    const assigned = (el as HTMLSlotElement).assignedNodes({ flatten: true });
    if (assigned.length > 0) return assigned;
  }
  return el.childNodes;
}

function safeComputeName(el: Element): string {
  try {
    return (computeAccessibleName(el) || "").replace(/\s+/g, " ").trim();
  } catch {
    return "";
  }
}

function safeComputeDescription(el: Element): string {
  try {
    return (computeAccessibleDescription(el) || "").replace(/\s+/g, " ").trim();
  } catch {
    return "";
  }
}

function tryFastLeafName(
  el: Element,
  closedShadowRoots: WeakMap<Element, ShadowRoot> | null,
): { readonly name: string; readonly pureLeaf: boolean } | null {
  if (
    el.hasAttribute("aria-label") ||
    el.hasAttribute("aria-labelledby") ||
    el.shadowRoot ||
    (closedShadowRoots && closedShadowRoots.get(el))
  ) {
    return null;
  }

  if (el.childElementCount === 0) {
    return {
      name: (el.textContent || "").replace(/\s+/g, " ").trim(),
      pureLeaf: true,
    };
  }

  const parts: string[] = [];
  let pureLeaf = true;

  function collect(parent: Element): boolean {
    const children = parent.childNodes;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (!child) continue;
      if (child.nodeType === 3) {
        const val = child.nodeValue;
        if (val) parts.push(val);
        continue;
      }
      if (child.nodeType !== 1) continue;

      const childEl = child as HTMLElement;
      if (childEl.hidden || childEl.inert === true || childEl.getAttribute("aria-hidden") === "true") {
        continue;
      }

      const ctag = childEl.tagName.toLowerCase();
      if (ctag === "br" || ctag === "wbr") {
        parts.push(" ");
        continue;
      }
      if (SKIP_TAGS.has(ctag)) continue;

      if (
        childEl.hasAttribute("aria-label") ||
        childEl.hasAttribute("aria-labelledby") ||
        childEl.hasAttribute("role") ||
        childEl.hasAttribute("tabindex") ||
        childEl.isContentEditable ||
        childEl.shadowRoot ||
        (closedShadowRoots && closedShadowRoots.get(childEl))
      ) {
        return false;
      }

      const inlineStyle = childEl.style;
      if (inlineStyle && (inlineStyle.display === "none" || inlineStyle.visibility === "hidden")) {
        continue;
      }

      if (ctag === "img") {
        const alt = childEl.getAttribute("alt");
        if (alt === "") continue;
        if (alt) {
          parts.push(" ", alt, " ");
          pureLeaf = false;
          continue;
        }
        return false;
      }

      if (ctag === "svg") {
        let hasSvgTitle = false;
        const svgChildren = childEl.children;
        for (let j = 0; j < svgChildren.length; j++) {
          const sc = svgChildren[j];
          if (sc && sc.tagName.toLowerCase() === "title") {
            hasSvgTitle = true;
            const t = (sc.textContent || "").trim();
            if (t) parts.push(" ", t, " ");
            break;
          }
        }
        if (hasSvgTitle) pureLeaf = false;
        continue;
      }

      if (!DECORATIVE_OR_INLINE_TAGS.has(ctag)) {
        return false;
      }

      if (!collect(childEl)) return false;
    }
    return true;
  }

  if (!collect(el)) return null;

  const text = parts.join("").replace(/\s+/g, " ").trim();
  if (!text && el.hasAttribute("title")) {
    return {
      name: (el.getAttribute("title") || "").replace(/\s+/g, " ").trim(),
      pureLeaf,
    };
  }
  return { name: text, pureLeaf };
}

function computeFastAccessibleName(
  el: Element,
  role: string,
  tag: string,
  closedShadowRoots: WeakMap<Element, ShadowRoot> | null,
): { readonly name: string; readonly pureLeaf: boolean } {
  const hasAriaLabelledBy = el.hasAttribute("aria-labelledby");
  const hasAriaLabel = el.hasAttribute("aria-label");
  const hasTitle = el.hasAttribute("title");

  if (hasAriaLabel && !hasAriaLabelledBy) {
    const v = (el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
    if (v) return { name: v, pureLeaf: false };
  }

  if (tag === "option" && !hasAriaLabelledBy && el.hasAttribute("label")) {
    return { name: (el as HTMLOptionElement).label.trim(), pureLeaf: true };
  }

  if (!NAME_FROM_CONTENTS_ROLES.has(role) && !LABELLED_CONTROL_ROLES.has(role)) {
    if (!hasAriaLabelledBy && !hasAriaLabel && !hasTitle) {
      return { name: "", pureLeaf: false };
    }
    if (hasTitle && !hasAriaLabelledBy && !hasAriaLabel) {
      return { name: (el.getAttribute("title") || "").replace(/\s+/g, " ").trim(), pureLeaf: false };
    }
    return { name: safeComputeName(el), pureLeaf: false };
  }

  if (tag === "img" && !hasAriaLabelledBy && !hasAriaLabel) {
    const alt = el.getAttribute("alt");
    if (alt !== null) return { name: alt.replace(/\s+/g, " ").trim(), pureLeaf: true };
    if (hasTitle) {
      return { name: (el.getAttribute("title") || "").replace(/\s+/g, " ").trim(), pureLeaf: true };
    }
    return { name: "", pureLeaf: true };
  }

  if (NAME_FROM_CONTENTS_ROLES.has(role) && tag !== "input") {
    const fast = tryFastLeafName(el, closedShadowRoots);
    if (fast !== null) return fast;
  }

  const name = safeComputeName(el);
  if (name) return { name, pureLeaf: false };

  const closedShadow = closedShadowRoots && closedShadowRoots.get(el);
  if (closedShadow && NAME_FROM_CONTENTS_ROLES.has(role)) {
    return {
      name: (closedShadow.textContent || "").replace(/\s+/g, " ").trim(),
      pureLeaf: false,
    };
  }

  return { name: "", pureLeaf: false };
}

function prefixSubtreeRefs(nodes: readonly MutableAXNode[], frameId: string): void {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (!n) continue;
    if (typeof n.ref === "string") {
      n.ref = `${frameId}:${n.ref}`;
    }
    if (Array.isArray(n.children)) {
      prefixSubtreeRefs(n.children, frameId);
    }
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, ms);
    Promise.resolve(promise)
      .then((val) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(val);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      });
  });
}

function composedParent(el: Element): Element | null {
  const parent = el.assignedSlot ?? el.parentElement;
  if (parent) return parent;
  return el.parentNode?.nodeType === 11 ? (el.parentNode as ShadowRoot).host : null;
}

function activeModal(doc: Document): HTMLDialogElement | undefined {
  try {
    // In background tabs a modal can own the backdrop without receiving focus.
    const hit = deepElementFromPoint(doc, 0, 0, (el) =>
      injectedPrivateRuntime?.closedShadowRoots?.get(el),
    );
    for (let cur = hit; cur; cur = composedParent(cur)) {
      if (cur.matches("dialog:modal")) return cur as HTMLDialogElement;
    }
    const focused = doc.activeElement?.closest<HTMLDialogElement>("dialog:modal");
    if (focused) return focused;
    const modals = doc.querySelectorAll<HTMLDialogElement>("dialog:modal");
    return modals[modals.length - 1];
  } catch {
    return undefined;
  }
}

async function buildAXTree(doc: Document, options: BuildOptions = {}): Promise<AXTreeSnapshot> {
  const start = performance.now();
  nextRef = Math.max(nextRef, options.refOffset ?? 0);
  let scopedTarget: Element | null = null;
  if (options.ref) {
    const resolved = await resolveRefWithRecovery(options.ref, true);
    if (!resolved.ok) {
      throw new Error(`${resolved.error}: ${resolved.message}`);
    }
    scopedTarget = resolved.el;
  }
  const myEpoch = ++snapshotEpoch;
  const waitFor = options.waitForText?.trim().toLowerCase();
  let waitTimedOut = false;
  if (waitFor) {
    const deadline = start + Math.min(options.timeoutMs ?? 3_000, 10_000);
    while (!doc.body?.innerText.toLowerCase().includes(waitFor)) {
      if (performance.now() >= deadline) {
        waitTimedOut = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
      if (myEpoch !== snapshotEpoch) throw new Error("A newer observation superseded this wait.");
    }
  }
  const win = doc.defaultView || window;
  const runtime = getProxyRuntime(win);
  const closedShadowRoots = options.closedShadowRoots ?? runtime?.closedShadowRoots ?? null;
  const fromProxyUrl = options.fromProxyUrl ?? runtime?.fromProxyUrl ?? ((u: string) => u);
  const requestChildFrameAX = options.requestChildFrameAX ?? runtime?.requestChildFrameAX ?? null;
  const maxNodes = options.maxNodes ?? 15000;
  let depth = options.depth ?? 0;
  const maxDepth = options.maxDepth ?? 4;
  const iframeTimeoutMs = Math.min(options.iframeTimeoutMs ?? 350, 350);

  const localRefRegistry = new Map<string, RefEntry>();
  const localChildFrameRegistry = new Map<string, WeakRef<HTMLIFrameElement>>();

  let truncated = false;
  let frameCounter = 0;
  let nodeCount = 0;
  const iframeTasks: Array<Promise<void>> = [];

  const activeEl = getDeepActiveElement(doc, closedShadowRoots);
  const activeDescendantEl = resolveActiveDescendant(activeEl);

  function assignRef(el: Element, role: string, name: string): string {
    // A new node must never inherit the ref of a removed control at the same index.
    let ref = elementRefs.get(el);
    if (!ref) {
      ref = `e${++nextRef}`;
      elementRefs.set(el, ref);
    }
    localRefRegistry.set(ref, {
      weakRef: new WeakRef(el),
      role,
      name,
      epoch: myEpoch,
    });
    return ref;
  }

  function walkChildren(
    el: Element,
    tag: string,
    parentRole: string,
    out: MutableAXNode[],
    insideInteractive = false,
    parentHasPointerCursor = false,
  ): void {
    if (tag === "details" && !(el as HTMLDetailsElement).open) {
      const children = el.children;
      for (let i = 0; i < children.length; i++) {
        const c = children[i];
        if (c && c.tagName.toLowerCase() === "summary") {
          walkNode(c, parentRole, out, insideInteractive, parentHasPointerCursor);
          break;
        }
      }
      return;
    }

    const list = getChildNodeList(el, tag, closedShadowRoots);
    for (let i = 0; i < list.length; i++) {
      if (nodeCount >= maxNodes) {
        truncated = true;
        break;
      }
      const child = list[i];
      if (child) walkNode(child, parentRole, out, insideInteractive, parentHasPointerCursor);
    }
  }

  function walkNode(
    node: Node,
    parentRole: string,
    out: MutableAXNode[],
    insideInteractive = false,
    parentHasPointerCursor = false,
  ): void {
    if (nodeCount >= maxNodes) {
      truncated = true;
      return;
    }

    if (node.nodeType === 3) {
      const text = (node.nodeValue || "").replace(/\s+/g, " ").trim();
      if (!text) return;
      if (parentRole && NAME_FROM_CONTENT_LEAF_ROLES.has(parentRole)) return;
      nodeCount++;
      out.push({ role: "text", name: text });
      return;
    }

    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (SKIP_TAGS.has(tag)) return;
    if (
      SVG_SHAPE_TAGS.has(tag) &&
      !el.hasAttribute("role") &&
      !el.hasAttribute("aria-label") &&
      !el.hasAttribute("aria-labelledby")
    ) {
      return;
    }

    const vis = getVisibilityState(el, win, tag);
    if (vis === "prune") return;
    if (vis === "self-only") {
      walkChildren(el, tag, parentRole, out, insideInteractive, parentHasPointerCursor);
      return;
    }

    if (tag === "iframe") {
      const iframeEl = el as HTMLIFrameElement;
      const frameName =
        computeFastAccessibleName(el, "iframe", tag, closedShadowRoots).name ||
        el.getAttribute("title") ||
        "";
      const frameRef = assignRef(el, "iframe", frameName);
      const frameNode: MutableAXNode = { role: "iframe", ref: frameRef };
      if (frameName) frameNode.name = frameName;
      nodeCount++;

      let accessedDirectly = false;
      try {
        const childDoc = iframeEl.contentDocument;
        if (childDoc && childDoc.body && childDoc.body.childNodes.length > 0 && depth < maxDepth) {
          accessedDirectly = true;
          const childBodyChildren: MutableAXNode[] = [];
          depth++;
          try {
            walkDocument(childDoc, "document", childBodyChildren);
          } finally {
            depth--;
          }
          if (childBodyChildren.length > 0) {
            frameNode.children = childBodyChildren;
          }
        }
      } catch {
        // Cross-origin proxied iframe
      }

      if (!accessedDirectly && requestChildFrameAX && iframeEl.contentWindow && depth < maxDepth) {
        const frameId = `f${++frameCounter}`;
        localChildFrameRegistry.set(frameId, new WeakRef(iframeEl));
        const remainingBudget = Math.max(100, maxNodes - nodeCount);
        iframeTasks.push(
          withTimeout(
            requestChildFrameAX(iframeEl.contentWindow, {
              depth: depth + 1,
              maxNodes: remainingBudget,
              timeoutMs: iframeTimeoutMs,
              frameId,
            }),
            iframeTimeoutMs,
          ).then((subTree) => {
            if (subTree && Array.isArray(subTree.children) && subTree.children.length > 0) {
              const mutableChildren = subTree.children as MutableAXNode[];
              prefixSubtreeRefs(mutableChildren, frameId);
              frameNode.children = mutableChildren;
              if (!frameNode.name && subTree.name) frameNode.name = subTree.name;
              if (subTree.meta && typeof subTree.meta.nodeCount === "number") {
                nodeCount += subTree.meta.nodeCount;
              }
            }
          }),
        );
      }

      out.push(frameNode);
      return;
    }

    const explicitRole = getExplicitRole(el);
    let role = explicitRole || getImplicitRole(el, tag);
    if (!role || role === "generic") {
      const live = el.getAttribute("aria-live");
      if (live === "polite") role = "status";
      if (live === "assertive") role = "alert";
    }

    if (role === "presentation" || role === "none") {
      if (isFocusableElement(el, tag)) {
        role = getImplicitRole(el, tag);
      } else {
        walkChildren(el, tag, parentRole, out, insideInteractive, parentHasPointerCursor);
        return;
      }
    }

    const hasSemanticRole = Boolean(role && !GENERIC_ROLES.has(role));
    const hasExplicitNameAttr = el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby");

    const baseInteractive =
      CONTROL_ROLES.has(role ?? "") ||
      isFocusableElement(el, tag) ||
      typeof (el as HTMLElement).onclick === "function" ||
      el.hasAttribute("onclick");

    let isPointerClickable = false;
    let hasPointerCursor = parentHasPointerCursor;
    if (!hasSemanticRole && !baseInteractive && !insideInteractive && !parentHasPointerCursor) {
      try {
        const cs = win.getComputedStyle(el);
        if (cs.cursor === "pointer") {
          hasPointerCursor = true;
          const rect = el.getBoundingClientRect();
          if (rect.width >= 4 && rect.height >= 4) {
            isPointerClickable = true;
          }
        }
      } catch {
        // ignore cross-realm style errors
      }
    }

    const interactive = baseInteractive || isPointerClickable;
    if (!hasSemanticRole && !hasExplicitNameAttr && !interactive) {
      walkChildren(el, tag, parentRole, out, insideInteractive, hasPointerCursor);
      return;
    }

    const effectiveRole = hasSemanticRole && role ? role : interactive ? "clickable" : "generic";
    const { name, pureLeaf } = computeFastAccessibleName(el, effectiveRole, tag, closedShadowRoots);
    const description =
      el.hasAttribute("aria-describedby") || el.hasAttribute("aria-description")
        ? safeComputeDescription(el)
        : "";

    const effectiveName =
      name ||
      (interactive && (effectiveRole === "generic" || effectiveRole === "clickable")
        ? (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 120)
        : "");

    const ref = assignRef(el, effectiveRole, effectiveName);
    const axNode: MutableAXNode = { role: effectiveRole, ref };
    if (interactive) axNode.interactive = true;
    if (effectiveName) axNode.name = effectiveName;
    if (description) axNode.description = description;

    Object.assign(
      axNode,
      collectStatesAndProps(el, effectiveRole, tag, fromProxyUrl, activeEl, activeDescendantEl),
    );
    // :invalid also matches untouched required fields, before the user has tried to submit.
    const rejected =
      (tag === "input" || tag === "textarea" || tag === "select") && el.matches(":user-invalid")
        ? (el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement)
        : undefined;
    if (rejected) axNode.invalid ??= true;
    if (axNode.invalid) {
      const errorId = el.getAttribute("aria-errormessage");
      const root = el.getRootNode() as Document | ShadowRoot;
      const explicit = errorId && root.getElementById(errorId)?.innerText?.trim();
      const message = explicit || (rejected?.type !== "password" && rejected?.validationMessage);
      if (message && !description.includes(message)) {
        axNode.description = [description, message].filter(Boolean).join(" ");
      }
    }

    nodeCount++;

    const skipChildWalk =
      tag === "input" ||
      tag === "img" ||
      tag === "hr" ||
      tag === "textarea" ||
      (pureLeaf && NAME_FROM_CONTENT_LEAF_ROLES.has(effectiveRole));

    if (!skipChildWalk) {
      const children: MutableAXNode[] = [];
      const childInsideInteractive = insideInteractive || interactive;
      walkChildren(el, tag, effectiveRole, children, childInsideInteractive, hasPointerCursor);
      if (
        children.length === 1 &&
        children[0]?.role === "text" &&
        axNode.name &&
        children[0].name === axNode.name
      ) {
        // already represented by axNode.name
      } else if (children.length > 0) {
        axNode.children = children;
      }
    }

    out.push(axNode);
  }

  function walkDocument(page: Document, role: string, out: MutableAXNode[]): void {
    const modal = activeModal(page);
    if (modal) walkNode(modal, role, out, false, false);
    else if (page.body) walkChildren(page.body, "body", role, out, false, false);
  }

  const rootChildren: MutableAXNode[] = [];
  if (scopedTarget) {
    walkNode(scopedTarget, "WebArea", rootChildren, false, false);
  } else {
    walkDocument(doc, "WebArea", rootChildren);
  }

  if (iframeTasks.length > 0) {
    await Promise.allSettled(iframeTasks);
  }

  // Only swap module-level registries if no newer buildAXTree() call started while awaiting iframes
  if (myEpoch === snapshotEpoch) {
    if (options.ref) {
      for (const [k, v] of localRefRegistry) refRegistry.set(k, v);
      for (const [k, v] of localChildFrameRegistry) childFrameRegistry.set(k, v);
    } else {
      refRegistry = localRefRegistry;
      childFrameRegistry = localChildFrameRegistry;
    }
  }

  const durationMs = Math.round((performance.now() - start) * 100) / 100;

  return {
    role: "WebArea",
    name: doc.title || "",
    children: rootChildren as readonly AXNode[],
    meta: {
      url: fromProxyUrl(win.location.href),
      title: doc.title || "",
      nodeCount,
      refCount: localRefRegistry.size,
      lastRef: nextRef,
      epoch: myEpoch,
      durationMs,
      viewport: {
        width: win.innerWidth,
        height: win.innerHeight,
        scrollY: Math.round(win.scrollY),
        pageHeight: doc.scrollingElement?.scrollHeight ?? win.innerHeight,
      },
      ...(truncated ? { truncated } : {}),
      ...(waitTimedOut ? { waitTimedOut } : {}),
    },
  };
}

// ============================================================================
// Closed-Loop Agent Action Execution: performAction()
// ============================================================================

function getActionableRect(el: Element): DOMRect {
  const rect = el.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) return rect;
  const children = el.children;
  for (let i = 0; i < children.length; i++) {
    const cr = children[i]?.getBoundingClientRect();
    if (cr && cr.width > 0 && cr.height > 0) return cr;
  }
  return rect;
}

function composedContains(ancestor: Element, node: Element): boolean {
  for (let cur: Element | null = node; cur; cur = composedParent(cur)) {
    if (cur === ancestor) return true;
  }
  return false;
}

function actionBlocker(el: Element): Extract<AXActionResult, { ok: false }> | undefined {
  const doc = el.ownerDocument;
  if (doc !== document) {
    const frame = doc.defaultView?.frameElement;
    if (!frame?.isConnected || (frame as HTMLIFrameElement).contentDocument !== doc) {
      return { ok: false, error: "STALE_REF", message: "The containing frame changed." };
    }
    const blocked = actionBlocker(frame);
    if (blocked) return blocked;
  }
  const modal = activeModal(doc);
  if (modal && !composedContains(modal, el)) {
    return {
      ok: false,
      error: "OCCLUDED",
      message: "A modal dialog opened over this control. Inspect the dialog first.",
      blockerTag: "dialog",
    };
  }
  for (let cur: Element | null = el; cur; cur = composedParent(cur)) {
    if (cur.hasAttribute("inert")) {
      return { ok: false, error: "DISABLED", message: "This section is inactive." };
    }
    // A modal escapes the inertness of its ancestors.
    if (cur === modal) break;
  }
}

function deepElementFromPoint(
  doc: Document,
  x: number,
  y: number,
  getClosedShadowRoot?: (el: Element) => ShadowRoot | undefined,
): Element | null {
  let hit = doc.elementFromPoint(x, y);
  let guard = 0;
  while (hit && guard < 20) {
    const shadow = hit.shadowRoot || (getClosedShadowRoot && getClosedShadowRoot(hit));
    if (!shadow || typeof shadow.elementFromPoint !== "function") break;
    const inner = shadow.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
    guard++;
  }
  return hit;
}

function isAssociatedLabel(hit: Element, target: Element): boolean {
  const label = hit.closest ? (hit.closest("label") as HTMLLabelElement | null) : null;
  if (!label) return false;
  if (label.control === target) return true;
  if (target.id && label.getAttribute("for") === target.id) return true;
  return label.contains(target);
}

function dispatchSynthetic(target: EventTarget, ev: Event, markFn?: (ev: Event) => void): boolean {
  if (typeof markFn === "function") {
    try {
      markFn(ev);
    } catch {
      // ignore
    }
  }
  return target.dispatchEvent(ev);
}

function focusForAction(el: HTMLElement): void {
  // Background frames must not take focus from the workbench composer.
  if (injectedPrivateRuntime && !el.ownerDocument.hasFocus()) return;
  el.focus?.({ preventScroll: true });
}

function highlightTarget(el: Element, win: Window): void {
  if (!injectedPrivateRuntime || !el.isConnected) return;
  try {
    if (win.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    el.animate(
      [
        { outline: "2px solid #3599ff", outlineOffset: "2px" },
        { outline: "2px solid transparent", outlineOffset: "4px" },
      ],
      { duration: 700, easing: "ease-out" },
    );
  } catch {
    // Page overrides of animation APIs must not change the action result.
  }
}

function dispatchClick(target: Element, event: MouseEvent, markFn?: (ev: Event) => void): void {
  const link =
    injectedPrivateRuntime?.toProxyUrl &&
    target.closest<HTMLAnchorElement>('a[href][target="_blank" i]:not([download])');
  if (!link || !/^https?:$/.test(link.protocol)) {
    dispatchSynthetic(target, event, markFn);
    return;
  }
  // The chat controls one tab. Keep native link activation and page cancellation in that tab.
  const original = link.target;
  link.target = "_self";
  try {
    dispatchSynthetic(target, event, markFn);
  } finally {
    if (link.target === "_self") link.target = original;
  }
}

function describeElement(
  el: Element,
  role?: string,
  name?: string,
  fromProxyUrl: (u: string) => string = (u) => u,
): AXElementDescriptor {
  const tag = el.tagName.toLowerCase();
  const rawHref = el.getAttribute("href");
  const href = rawHref ? fromProxyUrl(rawHref) : undefined;
  const rawText = (el.textContent || (el as HTMLInputElement).value || el.getAttribute("aria-label") || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return {
    tag,
    ...(role ? { role } : {}),
    ...(name ? { name: name.slice(0, 120) } : {}),
    ...(href ? { href } : {}),
    ...(rawText ? { text: rawText } : {}),
  };
}

function getHiddenReason(el: Element, win: Window): HiddenReason | null {
  if (!el.isConnected) return "detached";
  const htmlEl = el as HTMLElement;
  if (htmlEl.hidden) return "hidden";
  try {
    const cs = win.getComputedStyle(el);
    if (cs.display === "none" || cs.contentVisibility === "hidden") return "display:none";
    if (cs.visibility === "hidden" || cs.visibility === "collapse") return "visibility:hidden";
    if (Number(cs.opacity) === 0) return "opacity:0";
  } catch {
    // ignore cross-realm style errors
  }
  const rect = getActionableRect(el);
  if (rect.width <= 0 || rect.height <= 0) return "zero-size";
  return null;
}

type ProbeResult =
  | { readonly ok: true; readonly x: number; readonly y: number }
  | {
      readonly ok: false;
      readonly error: "OCCLUDED" | "NOT_VISIBLE";
      readonly message: string;
      readonly hiddenReason?: HiddenReason;
      readonly blockerTag?: string;
      readonly blockerText?: string;
    };

function probeActionPoint(
  el: Element,
  ref: string,
  doc: Document,
  win: Window,
  getClosedShadowRoot?: (e: Element) => ShadowRoot | undefined,
): ProbeResult {
  const rect = getActionableRect(el);
  if (rect.width <= 0 || rect.height <= 0) {
    return {
      ok: false,
      error: "NOT_VISIBLE",
      hiddenReason: "zero-size",
      message: `Element ${ref} has zero size.`,
    };
  }
  let blocker: Element | null = null;
  let blockerPoint: readonly [number, number] | null = null;
  for (const [fx, fy] of PROBE_POINTS) {
    const x = rect.left + rect.width * fx;
    const y = rect.top + rect.height * fy;
    if (x < 0 || y < 0 || x > win.innerWidth || y > win.innerHeight) continue;
    const hit = deepElementFromPoint(doc, x, y, getClosedShadowRoot);
    if (!hit) continue;
    if (hit === el || composedContains(el, hit) || isAssociatedLabel(hit, el)) {
      return { ok: true, x, y };
    }
    if (!blocker) {
      blocker = hit;
      blockerPoint = [x, y];
    }
  }
  if (blocker && blockerPoint) {
    return {
      ok: false,
      error: "OCCLUDED",
      message: `Element ${ref} is occluded at (${Math.round(blockerPoint[0])}, ${Math.round(blockerPoint[1])})`,
      blockerTag: blocker.tagName.toLowerCase(),
      blockerText: (blocker.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80),
    };
  }
  return {
    ok: false,
    error: "NOT_VISIBLE",
    hiddenReason: "outside-viewport",
    message: `Element ${ref} is outside the viewport.`,
  };
}

function mouseButtonSpec(button: MouseButton = "left"): { readonly button: number; readonly buttons: number } {
  if (button === "right") return { button: 2, buttons: 2 };
  if (button === "middle") return { button: 1, buttons: 4 };
  return { button: 0, buttons: 1 };
}

function modifierFlags(modifiers?: KeyModifiers) {
  return {
    ctrlKey: Boolean(modifiers?.ctrlKey || modifiers?.ctrl),
    shiftKey: Boolean(modifiers?.shiftKey || modifiers?.shift),
    altKey: Boolean(modifiers?.altKey || modifiers?.alt),
    metaKey: Boolean(modifiers?.metaKey || modifiers?.meta),
  };
}

function dispatchPointerAndMouseClick(
  el: HTMLElement,
  win: Window,
  cx: number,
  cy: number,
  opts: {
    readonly button?: MouseButton;
    readonly double?: boolean;
    readonly modifiers?: KeyModifiers;
    readonly markFn?: (ev: Event) => void;
  } = {},
): void {
  const winAny = win as unknown as typeof globalThis;
  const markFn = opts.markFn;
  const { button, buttons } = mouseButtonSpec(opts.button);
  const mods = modifierFlags(opts.modifiers);
  const common = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: win,
    clientX: cx,
    clientY: cy,
    button,
    ...mods,
  };
  const pointerDownInit = {
    ...common,
    buttons,
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
  };
  const pointerUpInit = {
    ...common,
    buttons: 0,
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
  };

  if (typeof winAny.PointerEvent === "function") {
    dispatchSynthetic(el, new winAny.PointerEvent("pointerover", pointerUpInit), markFn);
    dispatchSynthetic(el, new winAny.PointerEvent("pointerenter", { ...pointerUpInit, bubbles: false }), markFn);
  }
  dispatchSynthetic(el, new winAny.MouseEvent("mouseover", { ...common, buttons: 0 }), markFn);

  const clicks = opts.double ? 2 : 1;
  for (let i = 1; i <= clicks; i++) {
    if (typeof winAny.PointerEvent === "function") {
      dispatchSynthetic(el, new winAny.PointerEvent("pointerdown", pointerDownInit), markFn);
    }
    const mdNotCancelled = dispatchSynthetic(
      el,
      new winAny.MouseEvent("mousedown", { ...common, buttons, detail: i }),
      markFn,
    );
    if (mdNotCancelled && i === 1) focusForAction(el);

    if (typeof winAny.PointerEvent === "function") {
      dispatchSynthetic(el, new winAny.PointerEvent("pointerup", pointerUpInit), markFn);
    }
    dispatchSynthetic(el, new winAny.MouseEvent("mouseup", { ...common, buttons: 0, detail: i }), markFn);

    if (button === 2) {
      dispatchSynthetic(el, new winAny.MouseEvent("contextmenu", { ...common, buttons: 0, detail: i }), markFn);
    } else if (button === 1) {
      dispatchSynthetic(el, new winAny.MouseEvent("auxclick", { ...common, buttons: 0, detail: i }), markFn);
    } else {
      dispatchClick(el, new winAny.MouseEvent("click", { ...common, buttons: 0, detail: i }), markFn);
    }
  }

  if (opts.double && button === 0) {
    dispatchSynthetic(el, new winAny.MouseEvent("dblclick", { ...common, buttons: 0, detail: 2 }), markFn);
  }
}

function dispatchDrag(
  fromEl: HTMLElement,
  toEl: HTMLElement,
  win: Window,
  fromPt: { readonly x: number; readonly y: number },
  toPt: { readonly x: number; readonly y: number },
  markFn?: (ev: Event) => void,
): void {
  const winAny = win as unknown as typeof globalThis;
  const makeMouse = (type: string, x: number, y: number, buttons: number) =>
    new winAny.MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: win,
      clientX: x,
      clientY: y,
      button: 0,
      buttons,
    });
  const makePointer = (type: string, x: number, y: number, buttons: number) =>
    typeof winAny.PointerEvent === "function"
      ? new winAny.PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          composed: true,
          view: win,
          clientX: x,
          clientY: y,
          button: 0,
          buttons,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
        })
      : null;

  const dt = typeof winAny.DataTransfer === "function" ? new winAny.DataTransfer() : undefined;
  const makeDrag = (type: string, x: number, y: number) =>
    typeof winAny.DragEvent === "function"
      ? new winAny.DragEvent(type, {
          bubbles: true,
          cancelable: true,
          composed: true,
          view: win,
          clientX: x,
          clientY: y,
          dataTransfer: dt,
        })
      : null;

  const pd = makePointer("pointerdown", fromPt.x, fromPt.y, 1);
  if (pd) dispatchSynthetic(fromEl, pd, markFn);
  dispatchSynthetic(fromEl, makeMouse("mousedown", fromPt.x, fromPt.y, 1), markFn);

  const ds = makeDrag("dragstart", fromPt.x, fromPt.y);
  if (ds) dispatchSynthetic(fromEl, ds, markFn);

  const midX = (fromPt.x + toPt.x) / 2;
  const midY = (fromPt.y + toPt.y) / 2;
  const pm1 = makePointer("pointermove", midX, midY, 1);
  if (pm1) dispatchSynthetic(fromEl, pm1, markFn);
  dispatchSynthetic(fromEl, makeMouse("mousemove", midX, midY, 1), markFn);

  const pm2 = makePointer("pointermove", toPt.x, toPt.y, 1);
  if (pm2) dispatchSynthetic(toEl, pm2, markFn);
  dispatchSynthetic(toEl, makeMouse("mousemove", toPt.x, toPt.y, 1), markFn);

  const de = makeDrag("dragenter", toPt.x, toPt.y);
  if (de) dispatchSynthetic(toEl, de, markFn);
  const dOver = makeDrag("dragover", toPt.x, toPt.y);
  if (dOver) dispatchSynthetic(toEl, dOver, markFn);
  const drop = makeDrag("drop", toPt.x, toPt.y);
  if (drop) dispatchSynthetic(toEl, drop, markFn);

  const pu = makePointer("pointerup", toPt.x, toPt.y, 0);
  if (pu) dispatchSynthetic(toEl, pu, markFn);
  dispatchSynthetic(toEl, makeMouse("mouseup", toPt.x, toPt.y, 0), markFn);

  const dEnd = makeDrag("dragend", toPt.x, toPt.y);
  if (dEnd) dispatchSynthetic(fromEl, dEnd, markFn);
}

function readFieldValue(el: HTMLElement): string {
  const tag = el.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea") {
    const input = el as HTMLInputElement | HTMLTextAreaElement;
    if (tag === "input" && (input as HTMLInputElement).type.toLowerCase() === "password") {
      return input.value ? "••••" : "";
    }
    return input.value;
  }
  if (tag === "select") {
    const select = el as HTMLSelectElement;
    return Array.from(select.selectedOptions, (o) => o.label.trim() || o.value).join(", ");
  }
  return el.textContent ?? "";
}

function isReadOnlyElement(el: Element): boolean {
  const input = el as HTMLInputElement | HTMLTextAreaElement;
  return input.readOnly === true || el.getAttribute("aria-readonly") === "true";
}

function setNativeControlValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  win: Window,
  strValue: string,
): void {
  const winAny = win as unknown as typeof globalThis;
  const tag = el.tagName.toLowerCase();
  const prevValue = el.value;
  let proto: object | null = null;
  if (tag === "input" && winAny.HTMLInputElement) {
    proto = winAny.HTMLInputElement.prototype;
  } else if (tag === "textarea" && winAny.HTMLTextAreaElement) {
    proto = winAny.HTMLTextAreaElement.prototype;
  }

  const desc = proto ? Object.getOwnPropertyDescriptor(proto, "value") : undefined;
  if (desc && typeof desc.set === "function") {
    desc.set.call(el, strValue);
  } else {
    el.value = strValue;
  }

  const tracker = (el as unknown as { _valueTracker?: { setValue?: (v: string) => void } })._valueTracker;
  if (tracker && typeof tracker.setValue === "function") {
    tracker.setValue(prevValue);
  }
}

function selectOption(
  el: Element,
  win: Window,
  value: string,
  markFn?: (ev: Event) => void,
): { readonly ok: true } | { readonly ok: false; readonly error: "NOT_SELECT" | "OPTION_NOT_FOUND"; readonly message: string } {
  const winAny = win as unknown as typeof globalThis;
  const tag = el.tagName.toLowerCase();
  if (tag !== "select") {
    return { ok: false, error: "NOT_SELECT", message: `Element <${tag}> is not a <select>` };
  }
  const selectEl = el as HTMLSelectElement;
  const choices: string[] = [];
  for (const option of selectEl.options) {
    if (option.matches(":disabled") || option.hidden || option.parentElement?.hidden) continue;
    const label = option.label.trim();
    if (option.value === value || label === value) {
      // Assigning select.value would select the first duplicate, even if disabled.
      option.selected = true;
      dispatchSynthetic(
        selectEl,
        new winAny.Event("input", { bubbles: true, composed: true }),
        markFn,
      );
      dispatchSynthetic(
        selectEl,
        new winAny.Event("change", { bubbles: true, composed: true }),
        markFn,
      );
      return { ok: true };
    }
    if (choices.length < 6) choices.push((label || option.value).slice(0, 80));
  }
  return {
    ok: false,
    error: "OPTION_NOT_FOUND",
    message: choices.length
      ? `No matching option. Available labels include ${JSON.stringify(choices)}.`
      : "No enabled options.",
  };
}

function dispatchEdit(
  el: HTMLElement,
  type: "beforeinput" | "input",
  inputType: string,
  data: string | null,
  markFn?: (ev: Event) => void,
): boolean {
  const view = el.ownerDocument.defaultView ?? window;
  const init = {
    bubbles: true,
    composed: true,
    cancelable: type === "beforeinput",
    inputType,
    data,
  };
  const event =
    typeof view.InputEvent === "function"
      ? new view.InputEvent(type, init)
      : new view.Event(type, init);
  return dispatchSynthetic(el, event, markFn);
}

function fillElement(
  el: HTMLElement,
  value: string,
  markFn?: (ev: Event) => void,
  clear = true,
):
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly error: "READONLY" | "NOT_EDITABLE" | "NOT_SELECT" | "OPTION_NOT_FOUND" | "INVALID_ACTION";
      readonly message: string;
      readonly readonly?: boolean;
    } {
  const doc = el.ownerDocument;
  const win = doc.defaultView ?? window;
  const tag = el.tagName.toLowerCase();
  if (tag === "select") {
    focusForAction(el);
    return selectOption(el, win, value, markFn);
  }
  const input =
    tag === "input" || tag === "textarea" ? (el as HTMLInputElement | HTMLTextAreaElement) : null;
  if (!input && !el.isContentEditable) {
    return { ok: false, error: "NOT_EDITABLE", message: `Element <${tag}> is not fillable` };
  }
  if (isReadOnlyElement(el)) {
    return {
      ok: false,
      error: "READONLY",
      readonly: true,
      message: `Element <${tag}> is read-only.`,
    };
  }
  if (input) {
    if (
      ["checkbox", "radio", "file", "button", "submit", "image", "reset", "hidden"].includes(
        input.type,
      )
    ) {
      return {
        ok: false,
        error: "NOT_EDITABLE",
        message: `Cannot fill this ${input.type} control`,
      };
    }
    const targetValue = clear ? value : `${input.value}${value}`;
    if (
      input.maxLength >= 0 &&
      targetValue.length > input.maxLength &&
      /^(text|search|tel|url|email|password|textarea)$/.test(input.type)
    ) {
      return {
        ok: false,
        error: "INVALID_ACTION",
        message: `This field accepts at most ${input.maxLength} characters. The value was not changed.`,
      };
    }
  }

  focusForAction(el);
  const inputType = clear ? "insertReplacementText" : "insertText";
  if (!dispatchEdit(el, "beforeinput", inputType, value, markFn)) {
    return { ok: false, error: "NOT_EDITABLE", message: "The page cancelled the edit" };
  }

  if (input) {
    const previous = input.value;
    const nextVal = clear ? value : `${previous}${value}`;
    setNativeControlValue(input, win, nextVal);
    if (nextVal && !input.value) {
      input.value = previous;
      return {
        ok: false,
        error: "INVALID_ACTION",
        message: `Invalid ${input.type} value. The previous value was restored.`,
      };
    }
    dispatchEdit(el, "input", inputType, value, markFn);
  } else {
    // Changing the document selection can focus an otherwise background frame.
    const selection = doc.hasFocus() ? win.getSelection() : null;
    let inserted = false;
    if (selection) {
      const range = doc.createRange();
      range.selectNodeContents(el);
      if (!clear) range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
      try {
        inserted = doc.execCommand("insertText", false, value);
      } catch {
        // Some editing hosts do not support insertText.
      }
    }
    if (!inserted) {
      el.textContent = clear ? value : `${el.textContent ?? ""}${value}`;
      dispatchEdit(el, "input", inputType, value, markFn);
    }
  }
  dispatchSynthetic(el, new win.Event("change", { bubbles: true, composed: true }), markFn);
  return { ok: true };
}

function typeIntoElement(
  el: HTMLElement,
  win: Window,
  text: string,
  clear: boolean,
  markFn?: (ev: Event) => void,
):
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly error: "READONLY" | "NOT_EDITABLE" | "INVALID_ACTION";
      readonly message: string;
      readonly readonly?: boolean;
    } {
  const tag = el.tagName.toLowerCase();
  const input =
    tag === "input" || tag === "textarea" ? (el as HTMLInputElement | HTMLTextAreaElement) : null;
  if (!input && !el.isContentEditable) {
    return { ok: false, error: "NOT_EDITABLE", message: `Element <${tag}> does not accept typing` };
  }
  if (isReadOnlyElement(el)) {
    return { ok: false, error: "READONLY", readonly: true, message: `Element <${tag}> is read-only.` };
  }
  if (
    input &&
    ["checkbox", "radio", "file", "button", "submit", "image", "reset", "hidden"].includes(input.type)
  ) {
    return { ok: false, error: "NOT_EDITABLE", message: `Cannot type into this ${input.type} control` };
  }

  if (clear) {
    const cleared = fillElement(el, "", markFn, true);
    if (!cleared.ok) {
      return {
        ok: false,
        error: cleared.error === "READONLY" ? "READONLY" : "NOT_EDITABLE",
        message: cleared.message,
        ...(cleared.readonly ? { readonly: true } : {}),
      };
    }
  } else {
    focusForAction(el);
  }

  if (input) {
    try {
      const len = input.value.length;
      input.setSelectionRange(len, len);
    } catch {
      // input types like email/number may not support setSelectionRange
    }
    for (const ch of text) {
      const key = ch === "\n" ? "Enter" : ch;
      pressKeyOnElement(el, win, key, {}, markFn);
    }
    const winAny = win as unknown as typeof globalThis;
    dispatchSynthetic(el, new winAny.Event("change", { bubbles: true, composed: true }), markFn);
    return { ok: true };
  }

  const res = fillElement(el, text, markFn, false);
  if (!res.ok) {
    return {
      ok: false,
      error: res.error === "READONLY" ? "READONLY" : "NOT_EDITABLE",
      message: res.message,
      ...(res.readonly ? { readonly: true } : {}),
    };
  }
  return { ok: true };
}

function uploadFilesToInput(
  el: Element,
  win: Window,
  files: readonly UploadFilePayload[] | undefined,
  markFn?: (ev: Event) => void,
): { readonly ok: true; readonly fileCount: number } | { readonly ok: false; readonly error: "NOT_FILE_INPUT" | "INVALID_FILES"; readonly message: string } {
  const winAny = win as unknown as typeof globalThis;
  const tag = el.tagName.toLowerCase();
  const inputEl = el as HTMLInputElement;
  if (tag !== "input" || (inputEl.type || "").toLowerCase() !== "file") {
    return { ok: false, error: "NOT_FILE_INPUT", message: `Element <${tag}> is not an <input type="file">` };
  }
  if (!Array.isArray(files) || files.length === 0) {
    return { ok: false, error: "INVALID_FILES", message: "files must be a non-empty array" };
  }
  const dt = new winAny.DataTransfer();
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    if (!f) continue;
    let bytes: Uint8Array<ArrayBuffer>;
    if (typeof f.base64 === "string") {
      let bin: string;
      try {
        bin = win.atob(f.base64);
      } catch {
        return { ok: false, error: "INVALID_FILES", message: "Invalid base64 payload" };
      }
      bytes = new Uint8Array(new ArrayBuffer(bin.length));
      for (let j = 0; j < bin.length; j++) {
        bytes[j] = bin.charCodeAt(j);
      }
    } else if (typeof f.content === "string") {
      const encoded = new TextEncoder().encode(f.content);
      bytes = new Uint8Array(new ArrayBuffer(encoded.byteLength));
      bytes.set(encoded);
    } else {
      bytes = new Uint8Array(new ArrayBuffer(0));
    }
    dt.items.add(
      new winAny.File([bytes], f.name || `file-${i + 1}`, {
        type: f.type || "application/octet-stream",
      }),
    );
  }
  inputEl.files = dt.files;
  dispatchSynthetic(inputEl, new winAny.Event("input", { bubbles: true, composed: true }), markFn);
  dispatchSynthetic(inputEl, new winAny.Event("change", { bubbles: true, composed: true }), markFn);
  return { ok: true, fileCount: dt.files.length };
}

const SPECIAL_KEY_CODES: Record<string, { readonly code: string; readonly keyCode: number }> = {
  Enter: { code: "Enter", keyCode: 13 },
  Tab: { code: "Tab", keyCode: 9 },
  Escape: { code: "Escape", keyCode: 27 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  Home: { code: "Home", keyCode: 36 },
  End: { code: "End", keyCode: 35 },
  PageUp: { code: "PageUp", keyCode: 33 },
  PageDown: { code: "PageDown", keyCode: 34 },
  " ": { code: "Space", keyCode: 32 },
};

function applyTextKey(
  field: HTMLInputElement | HTMLTextAreaElement,
  key: string,
  markFn?: (ev: Event) => void,
): void {
  let { selectionStart: start, selectionEnd: end } = field;
  if (
    start === null ||
    end === null ||
    field.readOnly ||
    field.matches(':disabled, [aria-readonly="true"]')
  )
    return;

  const previous = field.value;
  const deleting = key === "Backspace" || key === "Delete";
  const newline = key === "Enter";
  const text = deleting ? "" : newline ? "\n" : key;
  let inputType = newline ? "insertLineBreak" : "insertText";
  if (deleting) {
    const back = key === "Backspace";
    inputType = back ? "deleteContentBackward" : "deleteContentForward";
    if (start === end) {
      const part = new Intl.Segmenter().segment(previous).containing(back ? start - 1 : end);
      if (!part) return;
      start = part.index;
      end = start + part.segment.length;
    }
  } else if (
    field.maxLength >= 0 &&
    previous.length - (end - start) + text.length > field.maxLength
  ) {
    return;
  }

  const data = deleting || newline ? null : text;
  if (!dispatchEdit(field, "beforeinput", inputType, data, markFn)) return;
  if (!field.isConnected || field.value !== previous) return;
  field.setRangeText(text, start, end, "end");
  dispatchEdit(field, "input", inputType, data, markFn);
}

function pressKeyOnElement(
  el: HTMLElement,
  win: Window,
  key: string,
  modifiers: KeyModifiers = {},
  markFn?: (ev: Event) => void,
): { readonly ok: true } | { readonly ok: false; readonly error: "INVALID_KEY"; readonly message: string } {
  const winAny = win as unknown as typeof globalThis;
  if (!key) {
    return { ok: false, error: "INVALID_KEY", message: "key is required" };
  }
  if (key === "Space") key = " ";
  focusForAction(el);

  const special = SPECIAL_KEY_CODES[key];
  const isPrintable = /^.$/u.test(key);
  const code = special
    ? special.code
    : isPrintable && /[a-zA-Z]/.test(key)
      ? `Key${key.toUpperCase()}`
      : isPrintable && /[0-9]/.test(key)
        ? `Digit${key}`
        : key;
  const keyCode = special ? special.keyCode : isPrintable ? key.charCodeAt(0) : 0;

  const init: KeyboardEventInit = {
    key,
    code,
    keyCode,
    which: keyCode,
    bubbles: true,
    cancelable: true,
    composed: true,
    ctrlKey: Boolean(modifiers.ctrlKey || modifiers.ctrl),
    shiftKey: Boolean(modifiers.shiftKey || modifiers.shift),
    altKey: Boolean(modifiers.altKey || modifiers.alt),
    metaKey: Boolean(modifiers.metaKey || modifiers.meta),
  };

  const dialog = key === "Escape" ? activeModal(el.ownerDocument) : undefined;
  let allowed = dispatchSynthetic(el, new winAny.KeyboardEvent("keydown", init), markFn);
  if (allowed && (isPrintable || key === "Enter")) {
    allowed = dispatchSynthetic(el, new winAny.KeyboardEvent("keypress", init), markFn);
  }

  // Dispatching a synthetic key does not run the browser's activation behavior.
  const activate = (target: Element) => {
    if (!target.isConnected || target.matches(":disabled")) return;
    dispatchClick(
      target,
      new winAny.MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: win,
      }),
      markFn,
    );
  };
  const plain = allowed && !init.ctrlKey && !init.altKey && !init.metaKey;
  if (plain && dialog?.open && dialog.closedBy !== "none") dialog.requestClose?.();
  if (
    plain &&
    el.isConnected &&
    (el instanceof winAny.HTMLInputElement || el instanceof winAny.HTMLTextAreaElement) &&
    (isPrintable ||
      key === "Backspace" ||
      key === "Delete" ||
      (key === "Enter" && el instanceof winAny.HTMLTextAreaElement))
  ) {
    applyTextKey(el, key, markFn);
  }
  const button = el.matches(
    "button, summary, input:is([type=button],[type=submit],[type=reset],[type=image])",
  );
  if (plain && key === "Enter" && el.isConnected) {
    if (button || el.matches("a[href], area[href]")) {
      activate(el);
    } else if (el instanceof winAny.HTMLInputElement && el.form) {
      const textField = (control: Element) =>
        control instanceof winAny.HTMLInputElement &&
        /^(text|search|tel|url|email|password|date|month|week|time|datetime-local|number)$/.test(
          control.type,
        );
      if (textField(el)) {
        const form = el.form;
        const controls = Array.from(form.elements);
        const submitter = controls.find(
          (control) =>
            (control instanceof winAny.HTMLButtonElement ||
              control instanceof winAny.HTMLInputElement) &&
            control.type === "submit",
        );
        if (submitter) activate(submitter);
        else if (!controls.some((other) => other !== el && textField(other))) form.requestSubmit();
      }
    }
  }
  const released = dispatchSynthetic(el, new winAny.KeyboardEvent("keyup", init), markFn);
  if (
    plain &&
    key === " " &&
    released &&
    (button || el.matches("input:is([type=checkbox],[type=radio])"))
  ) {
    activate(el);
  }

  return { ok: true };
}

function parseScrollDeltas(params: {
  readonly ref?: string;
  readonly deltaX?: number;
  readonly deltaY?: number;
}):
  | { readonly ok: true; readonly dx: number; readonly dy: number }
  | Extract<AXActionResult, { ok: false }> {
  if (
    (params.deltaX !== undefined && !Number.isFinite(params.deltaX)) ||
    (params.deltaY !== undefined && !Number.isFinite(params.deltaY))
  ) {
    return {
      ok: false,
      ref: params.ref,
      action: "scroll",
      error: "INVALID_ACTION",
      message: "deltaX and deltaY must be finite numbers",
    };
  }
  return {
    ok: true,
    dx: params.deltaX ?? 0,
    dy: params.deltaY ?? (params.deltaX === undefined ? 300 : 0),
  };
}

async function performAction(params: AXAction, bridges: ActionBridges = {}): Promise<AXActionResult> {
  const action = params.action;
  const force = "force" in params ? Boolean(params.force) : false;

  if (!action || typeof action !== "string") {
    return { ok: false, error: "INVALID_ACTION", message: "action is required" };
  }

  if (action === "wait") {
    const runtime = getProxyRuntime(window);
    const fromProxyUrl = runtime?.fromProxyUrl ?? ((u: string) => u);
    if (params.seconds !== undefined) {
      const ms = Math.min(Math.max(0, Number(params.seconds) || 0), 60) * 1000;
      await new Promise((resolve) => setTimeout(resolve, ms));
      return { ok: true, action };
    }
    if (!params.text && !params.textGone && !params.url) {
      return {
        ok: false,
        action,
        error: "INVALID_ACTION",
        message: "wait requires text, textGone, url, or seconds.",
      };
    }
    const timeoutMs = Math.min(Math.max(params.timeoutMs ?? 10_000, 100), 60_000);
    const deadline = performance.now() + timeoutMs;
    const wantText = params.text?.toLowerCase();
    const wantGone = params.textGone?.toLowerCase();
    const wantUrl = params.url;
    for (;;) {
      const bodyText = (document.body?.innerText ?? "").toLowerCase();
      const href = fromProxyUrl(window.location.href);
      const ok =
        (!wantText || bodyText.includes(wantText)) &&
        (!wantGone || !bodyText.includes(wantGone)) &&
        (!wantUrl || href.includes(wantUrl));
      if (ok) return { ok: true, action };
      if (performance.now() >= deadline) {
        const desc = params.text
          ? `page still does not show "${params.text}"`
          : params.textGone
            ? `page still shows "${params.textGone}"`
            : `page URL is still "${href}" (expected "${wantUrl}")`;
        return {
          ok: false,
          action,
          error: "WAIT_TIMEOUT",
          message: `Timed out after ${Math.round(timeoutMs / 1000)}s: ${desc}.`,
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }

  if (action === "drag") {
    if (!params.from || !params.to) {
      return { ok: false, action, error: "INVALID_REF", message: "drag requires from and to refs." };
    }
    const preToEntry = refRegistry.get(params.to);
    const preToEl = preToEntry?.weakRef.deref();
    const preservedTo: ResolvedRef | null =
      preToEntry && preToEl && preToEl.isConnected
        ? { ok: true, el: preToEl, entry: preToEntry }
        : null;
    const fromRes = await resolveRefWithRecovery(params.from, true);
    if (!fromRes.ok) return { ...fromRes, ref: params.from, action };
    const toRes = preservedTo ?? (await resolveRefWithRecovery(params.to, true));
    if (!toRes.ok) return { ...toRes, ref: params.to, action };

    const fromEl = fromRes.el as HTMLElement;
    const toEl = toRes.el as HTMLElement;
    const doc = fromEl.ownerDocument || document;
    const win = doc.defaultView || window;
    const runtime = getProxyRuntime(win);
    const fromProxyUrl = runtime?.fromProxyUrl ?? ((u: string) => u);
    const getClosedShadowRoot =
      bridges.getClosedShadowRoot ??
      (runtime?.closedShadowRoots ? (e: Element) => runtime.closedShadowRoots!.get(e) : undefined);
    const markFn = bridges.markSyntheticEvent ?? runtime?.markSyntheticEvent;
    const fromElement = describeElement(fromEl, fromRes.entry.role, fromRes.entry.name, fromProxyUrl);

    if (!force) {
      const fromHidden = getHiddenReason(fromEl, win);
      if (fromHidden) {
        return {
          ok: false,
          ref: params.from,
          action,
          error: "NOT_VISIBLE",
          hiddenReason: fromHidden,
          element: fromElement,
          message: `Drag source ${params.from} is not visible (${fromHidden}).`,
        };
      }
      const toHidden = getHiddenReason(toEl, win);
      if (toHidden) {
        return {
          ok: false,
          ref: params.to,
          action,
          error: "NOT_VISIBLE",
          hiddenReason: toHidden,
          element: describeElement(toEl, toRes.entry.role, toRes.entry.name, fromProxyUrl),
          message: `Drag target ${params.to} is not visible (${toHidden}).`,
        };
      }
    }

    fromEl.scrollIntoView?.({ block: "center", inline: "nearest", behavior: "instant" });
    const fromProbe = force
      ? (() => {
          const r = getActionableRect(fromEl);
          return { ok: true as const, x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()
      : probeActionPoint(fromEl, params.from, doc, win, getClosedShadowRoot);
    if (!fromProbe.ok) {
      return { ...fromProbe, ref: params.from, action, element: fromElement };
    }

    toEl.scrollIntoView?.({ block: "center", inline: "nearest", behavior: "instant" });
    const toProbe = force
      ? (() => {
          const r = getActionableRect(toEl);
          return { ok: true as const, x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()
      : probeActionPoint(toEl, params.to, doc, win, getClosedShadowRoot);
    if (!toProbe.ok) {
      return {
        ...toProbe,
        ref: params.to,
        action,
        element: describeElement(toEl, toRes.entry.role, toRes.entry.name, fromProxyUrl),
      };
    }

    highlightTarget(fromEl, win);
    highlightTarget(toEl, win);
    dispatchDrag(fromEl, toEl, win, fromProbe, toProbe, markFn);
    const target = `${fromRes.entry.name || fromRes.entry.role} -> ${toRes.entry.name || toRes.entry.role}`.slice(0, 120);
    return {
      ok: true,
      ref: params.from,
      action,
      element: fromElement,
      target,
      ...(fromRes.recoveredRef ? { recoveredRef: fromRes.recoveredRef } : {}),
    };
  }

  const ref = "ref" in params ? params.ref : undefined;

  if (action === "scroll" && !ref) {
    const parsed = parseScrollDeltas(params);
    if (!parsed.ok) return parsed;
    window.scrollBy({ left: parsed.dx, top: parsed.dy, behavior: "instant" });
    return { ok: true, action };
  }
  if (action === "press" && !ref) {
    const doc = document;
    const win = window;
    const runtime = getProxyRuntime(win);
    const markFn = bridges.markSyntheticEvent ?? runtime?.markSyntheticEvent;
    const active = getDeepActiveElement(doc, runtime?.closedShadowRoots ?? null);
    const target =
      active instanceof HTMLElement
        ? active
        : (doc.body ?? (doc.documentElement as HTMLElement | null));
    if (!target) {
      return { ok: false, action, error: "INVALID_ACTION", message: "No active target element for press" };
    }
    const res = pressKeyOnElement(target, win, params.key, params.modifiers, markFn);
    return res.ok ? { ok: true, action } : { ...res, action };
  }
  if (!ref || typeof ref !== "string") {
    return { ok: false, error: "INVALID_REF", message: "ref is required" };
  }

  const colonIdx = ref.indexOf(":");
  if (colonIdx > 0 && ref[0] === "f") {
    const frameId = ref.slice(0, colonIdx);
    const innerRef = ref.slice(colonIdx + 1);
    const iframeEl = childFrameRegistry.get(frameId)?.deref();
    if (!iframeEl || !iframeEl.isConnected || !iframeEl.contentWindow) {
      return {
        ok: false,
        ref,
        action,
        error: "STALE_REF",
        hiddenReason: "detached",
        message: `Child frame ${frameId} is detached`,
      };
    }
    const blocked = actionBlocker(iframeEl);
    if (blocked) return { ...blocked, ref, action };
    const sendToChildFrame = bridges.sendToChildFrame;
    if (typeof sendToChildFrame !== "function") {
      return { ok: false, ref, action, error: "NO_FRAME_BRIDGE", message: "Cannot act inside this nested iframe directly." };
    }
    return await sendToChildFrame(iframeEl.contentWindow, {
      ...params,
      ref: innerRef,
    });
  }

  const resolved = await resolveRefWithRecovery(ref, true);
  if (!resolved.ok) {
    return { ...resolved, ref, action };
  }
  const { el, entry, recoveredRef } = resolved;

  const target = entry.name ? entry.name.slice(0, 100) : entry.role;
  const doc = el.ownerDocument || document;
  const win = doc.defaultView || window;
  const runtime = getProxyRuntime(win);
  const fromProxyUrl = runtime?.fromProxyUrl ?? ((u: string) => u);
  const element = describeElement(el, entry.role, entry.name, fromProxyUrl);
  const htmlEl = el as HTMLElement & { disabled?: boolean };
  const blocked = actionBlocker(el);
  if (blocked) return { ...blocked, ref, action, element };
  const getClosedShadowRoot =
    bridges.getClosedShadowRoot ??
    (runtime?.closedShadowRoots ? (e: Element) => runtime.closedShadowRoots!.get(e) : undefined);
  const markFn = bridges.markSyntheticEvent ?? runtime?.markSyntheticEvent;

  const allowHidden = force || ("allowHidden" in params && Boolean(params.allowHidden));

  if (
    !force &&
    action !== "hover" &&
    action !== "scroll" &&
    (htmlEl.disabled === true ||
      el.matches(":disabled") ||
      el.getAttribute("aria-disabled") === "true")
  ) {
    return { ok: false, ref, action, error: "DISABLED", element, message: `Element ${ref} is disabled` };
  }

  const hiddenReason = getHiddenReason(el, win);
  if (!allowHidden && action !== "scroll" && action !== "upload" && hiddenReason) {
    return {
      ok: false,
      ref,
      action,
      error: "NOT_VISIBLE",
      hiddenReason,
      element,
      message: `Element ${ref} is not visible (${hiddenReason}).`,
    };
  }

  if (typeof el.scrollIntoView === "function" && action !== "scroll" && action !== "upload") {
    try {
      const rect = el.getBoundingClientRect();
      if (
        rect.top < 0 ||
        rect.bottom > win.innerHeight ||
        rect.left < 0 ||
        rect.right > win.innerWidth
      ) {
        el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      } else {
        el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      }
    } catch {
      el.scrollIntoView({ block: "center", inline: "nearest" });
    }
  }

  if (action === "click" || action === "hover") {
    let cx: number;
    let cy: number;
    if (allowHidden) {
      const rect = getActionableRect(el);
      cx = rect.left + rect.width / 2;
      cy = rect.top + rect.height / 2;
    } else {
      const probe = probeActionPoint(el, ref, doc, win, getClosedShadowRoot);
      if (!probe.ok) {
        return { ...probe, ref, action, element };
      }
      cx = probe.x;
      cy = probe.y;
    }

    highlightTarget(el, win);
    if (action === "click") {
      const urlBefore = win.location.href;
      const scrollBefore = `${win.scrollX},${win.scrollY}`;
      const checkedBefore = (el as HTMLInputElement).checked;
      const valueBefore = (el as HTMLInputElement).value;
      const openBefore = (el as HTMLDetailsElement | HTMLDialogElement).open;

      let mutated = false;
      const rootForObserve = doc.documentElement || doc.body;
      const observer =
        rootForObserve && typeof MutationObserver === "function"
          ? new MutationObserver(() => {
              mutated = true;
            })
          : null;
      if (observer && rootForObserve) {
        observer.observe(rootForObserve, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        });
      }

      try {
        dispatchPointerAndMouseClick(htmlEl, win, cx, cy, {
          button: params.button,
          double: params.double,
          modifiers: params.modifiers,
          markFn,
        });
        await new Promise((resolve) => setTimeout(resolve, 80));
      } finally {
        observer?.disconnect();
      }

      const urlAfter = win.location.href;
      const scrollAfter = `${win.scrollX},${win.scrollY}`;
      const navigated =
        urlAfter !== urlBefore
          ? { from: fromProxyUrl(urlBefore), to: fromProxyUrl(urlAfter) }
          : undefined;
      const stateChanged =
        (el as HTMLInputElement).checked !== checkedBefore ||
        (el as HTMLInputElement).value !== valueBefore ||
        (el as HTMLDetailsElement | HTMLDialogElement).open !== openBefore;
      const isPressable =
        PRESSABLE_ROLES.has(entry.role) &&
        !params.double &&
        (params.button ?? "left") === "left";
      const noEffect =
        isPressable && !navigated && scrollAfter === scrollBefore && !mutated && !stateChanged
          ? true
          : undefined;

      const note =
        allowHidden && hiddenReason
          ? `Clicked hidden element (${hiddenReason}) because allowHidden/force was set.`
          : undefined;

      return {
        ok: true,
        ref,
        action,
        element,
        target,
        ...(navigated ? { navigated } : {}),
        ...(noEffect ? { noEffect } : {}),
        ...(note ? { note } : {}),
        ...(recoveredRef ? { recoveredRef } : {}),
      };
    }

    const winAny = win as unknown as typeof globalThis;
    const common = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: win,
      clientX: cx,
      clientY: cy,
    };
    if (typeof winAny.PointerEvent === "function") {
      dispatchSynthetic(el, new winAny.PointerEvent("pointerover", { ...common, pointerId: 1, pointerType: "mouse" }), markFn);
      dispatchSynthetic(el, new winAny.PointerEvent("pointerenter", { ...common, bubbles: false, pointerId: 1, pointerType: "mouse" }), markFn);
      dispatchSynthetic(el, new winAny.PointerEvent("pointermove", { ...common, pointerId: 1, pointerType: "mouse" }), markFn);
    }
    dispatchSynthetic(el, new winAny.MouseEvent("mouseover", common), markFn);
    dispatchSynthetic(el, new winAny.MouseEvent("mousemove", common), markFn);
    return {
      ok: true,
      ref,
      action,
      element,
      target,
      ...(recoveredRef ? { recoveredRef } : {}),
    };
  }

  if ((action === "fill" || action === "type" || action === "select") && isReadOnlyElement(el)) {
    return {
      ok: false,
      ref,
      action,
      error: "READONLY",
      readonly: true,
      element,
      message: "The control is read-only.",
    };
  }

  if (action === "fill") {
    const clear = params.clear !== false;
    const expected = clear ? params.value : `${readFieldValue(htmlEl)}${params.value}`;
    const res = fillElement(htmlEl, params.value, markFn, clear);
    if (!res.ok) return { ...res, ref, action, element };
    if (params.submit) {
      pressKeyOnElement(htmlEl, win, "Enter", {}, markFn);
    }
    highlightTarget(el, win);
    const focused = getDeepActiveElement(doc, runtime?.closedShadowRoots ?? null) === el;
    const valueAfter = readFieldValue(htmlEl);
    const isPassword =
      el.tagName.toLowerCase() === "input" && (el as HTMLInputElement).type.toLowerCase() === "password";
    let note: string | undefined;
    if (!params.submit && !isPassword && valueAfter !== expected) {
      note = `Field reads "${valueAfter.slice(0, 120)}" after fill (expected "${expected.slice(0, 120)}"); the page may have reformatted or rejected the input.`;
    }
    return {
      ok: true,
      ref,
      action,
      element,
      target,
      focused,
      valueAfter,
      ...(note ? { note } : {}),
      ...(recoveredRef ? { recoveredRef } : {}),
    };
  }

  if (action === "type") {
    const clear = Boolean(params.clear);
    const expected = clear ? params.text : `${readFieldValue(htmlEl)}${params.text}`;
    const res = typeIntoElement(htmlEl, win, params.text, clear, markFn);
    if (!res.ok) return { ...res, ref, action, element };
    if (params.submit) {
      pressKeyOnElement(htmlEl, win, "Enter", {}, markFn);
    }
    highlightTarget(el, win);
    const focused = getDeepActiveElement(doc, runtime?.closedShadowRoots ?? null) === el;
    const valueAfter = readFieldValue(htmlEl);
    const isPassword =
      el.tagName.toLowerCase() === "input" && (el as HTMLInputElement).type.toLowerCase() === "password";
    let note: string | undefined;
    if (!params.submit && !isPassword && valueAfter !== expected) {
      note = `Field reads "${valueAfter.slice(0, 120)}" after type (expected "${expected.slice(0, 120)}"); the page may have reformatted or rejected the input.`;
    }
    return {
      ok: true,
      ref,
      action,
      element,
      target,
      focused,
      valueAfter,
      ...(note ? { note } : {}),
      ...(recoveredRef ? { recoveredRef } : {}),
    };
  }

  if (action === "select") {
    const res = selectOption(el, win, params.value, markFn);
    if (res.ok) highlightTarget(el, win);
    return res.ok
      ? {
          ok: true,
          ref,
          action,
          element,
          target,
          valueAfter: readFieldValue(htmlEl),
          ...(recoveredRef ? { recoveredRef } : {}),
        }
      : { ...res, ref, action, element };
  }

  if (action === "upload") {
    const res = uploadFilesToInput(el, win, params.files, markFn);
    return res.ok
      ? {
          ok: true,
          ref,
          action,
          element,
          target,
          fileCount: res.fileCount,
          ...(recoveredRef ? { recoveredRef } : {}),
        }
      : { ...res, ref, action, element };
  }

  if (action === "press") {
    const res = pressKeyOnElement(htmlEl, win, params.key, params.modifiers, markFn);
    return res.ok
      ? { ok: true, ref, action, element, target, ...(recoveredRef ? { recoveredRef } : {}) }
      : { ...res, ref, action, element };
  }

  if (action === "scroll") {
    const parsed = parseScrollDeltas(params);
    if (!parsed.ok) return parsed;
    const { dx, dy } = parsed;
    if (el === doc.body || el === doc.documentElement) {
      win.scrollBy({ left: dx, top: dy, behavior: "instant" });
    } else if (typeof el.scrollBy === "function") {
      el.scrollBy({ left: dx, top: dy, behavior: "instant" });
    } else {
      el.scrollLeft += dx;
      el.scrollTop += dy;
    }
    return {
      ok: true,
      ref,
      action,
      element,
      target,
      ...(recoveredRef ? { recoveredRef } : {}),
    };
  }

  return { ok: false, ref, action, error: "UNKNOWN_ACTION", message: `Unsupported action: ${String(action)}` };
}

async function extractMarkdown(
  doc: Document,
  options: MarkdownSnapshotOptions = {},
): Promise<MarkdownSnapshot> {
  const win = doc.defaultView || window;
  const runtime = getProxyRuntime(win);
  const fromProxyUrl = runtime?.fromProxyUrl ?? ((u: string) => u);
  let rootElement: Element | null = null;
  if (options.ref) {
    const resolved = await resolveRefWithRecovery(options.ref, true);
    if (!resolved.ok) {
      throw new Error(`${resolved.error}: ${resolved.message}`);
    }
    rootElement = resolved.el;
  }
  return extractMarkdownFromDocument(doc, { ...options, rootElement, fromProxyUrl });
}

const browserAxApi = Object.freeze({
  buildAXTree,
  extractMarkdown,
  performAction,
  getElementByRef,
  resolveElementByRef,
});

injectedPrivateRuntime?.registerModule?.("browser-ax", browserAxApi);
