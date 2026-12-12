import { expect, test } from "./fixtures.ts";
import { evidence, mount, transcriptNextOptions } from "./chat-transcript-next.helpers.ts";

test.use(transcriptNextOptions);

test("tablet image previews keep controls clear of image content", async ({ page }) => {
  await page.setViewportSize({ width: process.env.UX_NARROW === "1" ? 390 : 640, height: 600 });
  await page.route("**/transcript-image-*.svg", route => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="600"><rect width="1000" height="600" fill="#18597e"/><rect x="1" y="1" width="998" height="598" fill="none" stroke="white" stroke-width="6"/><text x="30" y="300" fill="white" font-size="28">LEFT EDGE</text><text x="810" y="300" fill="white" font-size="28">RIGHT EDGE</text></svg>' }));
  await mount(page, "lightbox");
  await page.getByRole("button", { name: "Preview diagrams" }).click();
  const dialog = page.getByRole("dialog", { name: "Image preview" });
  await expect.poll(() => dialog.locator("img").evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1000);
  await evidence(page, "preview-control-gutters");
  const image = (await dialog.locator("img").boundingBox())!;
  for (const name of ["Previous image", "Next image"]) {
    const control = (await dialog.getByRole("button", { name, exact: true }).boundingBox())!;
    expect(control.x + control.width <= image.x || control.x >= image.x + image.width || control.y + control.height <= image.y || control.y >= image.y + image.height).toBe(true);
  }
});
