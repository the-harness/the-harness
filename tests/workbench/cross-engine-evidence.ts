import { mkdirSync } from "node:fs";
import type { Page } from "./fixtures.ts";

export async function capture(page: Page, issue: string) {
  const folder = process.env.CROSS_ENGINE_EVIDENCE;
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  await page.screenshot({
    path: `${folder}/${issue}-${process.env.CROSS_ENGINE_PHASE ?? "after"}.png`,
    animations: "disabled",
  });
}

export const browserName = process.env.CROSS_ENGINE_BROWSER === "chromium" ? "chromium" : "webkit";
