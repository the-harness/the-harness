const CHROME_SELECTOR = [
  ".md-code-head",
  ".md-table-actions",
  ".sr-only",
  "button",
  '[role="toolbar"]',
  '[aria-hidden="true"]',
].join(",");

export function handleSanitizedCopy(event: ClipboardEvent, root: HTMLElement | undefined): void {
  if (event.defaultPrevented || !root || !event.clipboardData) return;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;

  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return;

  const container = document.createElement("div");
  const ancestor = range.commonAncestorContainer;
  const element = ancestor instanceof Element ? ancestor : ancestor.parentElement;
  let contents: Node = range.cloneContents();
  for (let context = element; context && context !== root; context = context.parentElement) {
    const wrapper = context.cloneNode(false);
    wrapper.appendChild(contents);
    contents = wrapper;
  }
  container.appendChild(contents);

  const sourceItems = Array.from(root.querySelectorAll<HTMLLIElement>("ol > li"))
    .filter((item) => range.intersectsNode(item));
  for (const [index, item] of container.querySelectorAll<HTMLLIElement>("ol > li").entries()) {
    const source = sourceItems[index];
    if (!source) continue;
    const list = source.parentElement as HTMLOListElement;
    let ordinal = list.hasAttribute("start") ? list.start
      : list.reversed ? list.querySelectorAll(":scope > li").length : 1;
    for (const sibling of list.children) {
      if (!(sibling instanceof HTMLLIElement)) continue;
      if (sibling.hasAttribute("value")) ordinal = sibling.value;
      if (sibling === source) break;
      ordinal += list.reversed ? -1 : 1;
    }
    item.value = ordinal;
  }
  const sourceListItems = Array.from(root.querySelectorAll("li"))
    .filter((item) => range.intersectsNode(item));
  const completeItems = new Set(Array.from(container.querySelectorAll("li"))
    .filter((item, index) => item.textContent === sourceListItems[index]?.textContent));

  for (const formula of container.querySelectorAll<HTMLElement>("[data-copy-math]")) {
    formula.replaceWith(document.createTextNode(formula.dataset.copyMath ?? ""));
  }
  for (const image of container.querySelectorAll<HTMLElement>("[data-copy-image]")) {
    image.replaceWith(document.createTextNode(image.dataset.copyImage ?? ""));
  }
  for (const checkbox of container.querySelectorAll(".checkbox-node")) {
    checkbox.replaceWith(document.createTextNode(checkbox.getAttribute("aria-label") === "checked" ? "[x]" : "[ ]"));
  }
  for (const cell of container.querySelectorAll("th, td")) {
    if (cell.classList.contains("text-right")) cell.setAttribute("align", "right");
    else if (cell.classList.contains("text-center")) cell.setAttribute("align", "center");
    else if (cell.classList.contains("text-left")) cell.setAttribute("align", "left");
    for (const wrapper of cell.querySelectorAll(".markstream-vue, .node-slot, .node-content")) {
      wrapper.replaceWith(...wrapper.childNodes);
    }
  }
  for (const el of container.querySelectorAll(CHROME_SELECTOR)) {
    el.remove();
  }
  for (const el of container.querySelectorAll<HTMLElement>("*")) {
    el.removeAttribute("style");
    el.removeAttribute("class");
  }

  for (const code of container.querySelectorAll<HTMLElement>("code")) {
    code.style.whiteSpace = "pre-wrap";
  }
  for (const link of container.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    link.setAttribute("href", link.href);
  }
  for (const image of container.querySelectorAll<HTMLImageElement>("img[src]")) {
    image.setAttribute("src", image.src);
  }

  const html = container.innerHTML;
  for (const image of container.querySelectorAll("img")) {
    image.replaceWith(document.createTextNode(image.alt));
  }
  for (const item of container.querySelectorAll("li")) {
    if (!completeItems.has(item)) continue;
    const list = item.parentElement;
    const number = item.getAttribute("value")
      ?? String(Number(list?.getAttribute("start") ?? 1) + Array.from(list?.children ?? []).indexOf(item));
    const marker = list?.tagName === "OL" ? `${number}. ` : "- ";
    let depth = 0;
    for (let parent = list?.parentElement; parent && parent !== container; parent = parent.parentElement) {
      if (parent.tagName === "LI") depth++;
    }
    const prefix = document.createElement("span");
    prefix.style.whiteSpace = "pre";
    prefix.textContent = `${"  ".repeat(depth)}${marker}`;
    const paragraphs = Array.from(item.querySelectorAll("p"))
      .filter((paragraph) => paragraph.closest("li") === item);
    (paragraphs[0] ?? item).prepend(prefix);
    for (const paragraph of paragraphs.slice(1)) {
      const continuation = prefix.cloneNode(false) as HTMLSpanElement;
      continuation.textContent = " ".repeat(depth * 2 + marker.length);
      paragraph.prepend(continuation);
    }
  }
  container.inert = true;
  container.style.cssText = "position:fixed;left:-100000px;top:0;opacity:0;pointer-events:none";
  if (element) container.style.whiteSpace = getComputedStyle(element).whiteSpace;
  for (const el of container.querySelectorAll("[src], [srcset], [href], [poster]")) {
    for (const name of ["src", "srcset", "href", "poster"]) el.removeAttribute(name);
  }
  document.body.append(container);
  const plainText = container.innerText;
  container.remove();

  event.clipboardData.setData("text/plain", plainText);
  event.clipboardData.setData("text/html", html);
  event.preventDefault();
}
