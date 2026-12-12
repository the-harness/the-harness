export async function inspectFileIconPaint(element: HTMLElement) {
  await document.fonts.ready;
  const style = getComputedStyle(element);
  const before = getComputedStyle(element, "::before");
  if (before.fontFamily) await document.fonts.load(`16px ${before.fontFamily}`);
  const decode = async (image: string) => {
    if (!image.startsWith("url(")) return false;
    const source = new Image();
    source.src = JSON.parse(image.slice(4, -1));
    await source.decode();
    return source.naturalWidth > 0 && source.naturalHeight > 0;
  };
  const bounds = element.getBoundingClientRect();
  return {
    className: element.className,
    image: style.backgroundImage,
    maskImage: style.maskImage,
    imageDecoded: await decode(style.backgroundImage),
    maskDecoded: await decode(style.maskImage),
    color: style.color,
    backgroundColor: style.backgroundColor,
    content: before.content,
    font: before.fontFamily,
    fontLoaded: document.fonts.check(`16px ${before.fontFamily}`),
    width: bounds.width,
    height: bounds.height,
    visible: bounds.width > 0 && bounds.height > 0 && style.visibility === "visible" && Number(style.opacity) > 0,
  };
}
