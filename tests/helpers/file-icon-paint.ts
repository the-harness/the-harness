import type { Locator } from "@playwright/test";

export async function inspectFileIconPaint(icon: Locator) {
  const paint = await icon.evaluate(async (element) =>
    (await import("/tests/file-icon-paint.fixture.ts")).inspectFileIconPaint(element as HTMLElement),
  );
  if (!paint.visible) return { ...paint, foregroundPixels: 0, otherPixels: 0, distinctColors: 0 };
  const screenshot = await icon.screenshot({ animations: "disabled" });
  const pixels = await icon.page().evaluate(
    async ({ source, color }) => {
      const image = new Image();
      image.src = source;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d")!;
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const foreground = context.getImageData(0, 0, 1, 1).data;
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0);
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let foregroundPixels = 0;
      const colors = new Set<string>();
      for (let i = 0; i < data.length; i += 4) {
        colors.add(`${data[i]},${data[i + 1]},${data[i + 2]},${data[i + 3]}`);
        if (data[i] === foreground[0] && data[i + 1] === foreground[1] && data[i + 2] === foreground[2] && data[i + 3] === 255)
          foregroundPixels++;
      }
      return { foregroundPixels, otherPixels: data.length / 4 - foregroundPixels, distinctColors: colors.size };
    },
    { source: `data:image/png;base64,${screenshot.toString("base64")}`, color: paint.color },
  );
  return { ...paint, ...pixels };
}
