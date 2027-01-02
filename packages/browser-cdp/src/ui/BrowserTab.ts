import type { BrowserSessionId } from "@harness/browser";
import { TabDescriptor } from "@harness/ui-tabs";
import { variant } from "@harness/variants";
import { z } from "zod";

export function formatCdpTabTitle(title?: string, url?: string): string {
  const trimmedTitle = title?.trim();
  if (trimmedTitle) return trimmedTitle;
  const trimmedUrl = url?.trim();
  if (trimmedUrl && trimmedUrl !== "about:blank") {
    try {
      const parsed = new URL(/^https?:\/\//i.test(trimmedUrl) ? trimmedUrl : `https://${trimmedUrl}`);
      return parsed.hostname || trimmedUrl;
    } catch {
      return trimmedUrl;
    }
  }
  return "Browser (CDP)";
}

@variant("harness:browser-cdp:browser-tab")
export class CdpBrowserTabDescriptor extends TabDescriptor.withFields({
  sessionId: z.custom<BrowserSessionId>((v) => typeof v === "string"),
  initialUrl: z.string().optional(),
}) {

  get key(): string {
    return `browser-cdp:${this.sessionId}`;
  }

  get defaultTitle(): string {
    return formatCdpTabTitle(undefined, this.initialUrl);
  }
}
