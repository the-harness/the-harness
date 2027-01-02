import type { BrowserSessionId } from "@harness/browser";
import {
  TabDescriptor,
  type OpenTabOptions,
  type TabInstance,
  type UiTabsService,
} from "@harness/ui-tabs";
import { variant } from "@harness/variants";
import { z } from "zod";
import { normalizeBrowserAddress } from "../contract.ts";

export function formatBrowserTabTitle(title?: string, url?: string): string {
  const trimmedTitle = title?.trim();
  if (trimmedTitle) return trimmedTitle;
  const trimmedUrl = url?.trim();
  if (trimmedUrl) {
    try {
      const parsed = new URL(
        /^https?:\/\//i.test(trimmedUrl) ? trimmedUrl : `https://${trimmedUrl}`,
      );
      return parsed.hostname || trimmedUrl;
    } catch {
      return trimmedUrl;
    }
  }
  return "Browser";
}

@variant("harness:browser-proxy:browser-tab")
export class BrowserTabDescriptor extends TabDescriptor.withFields({
  sessionId: z.custom<BrowserSessionId>((v) => typeof v === "string"),
  initialUrl: z.string().optional(),
}) {

  get key(): string {
    return `browser:${this.sessionId}`;
  }

  get defaultTitle(): string {
    return formatBrowserTabTitle(undefined, this.initialUrl);
  }
}

let tabCounter = 1;

export function nextBrowserTabId(): string {
  return `browser-tab-${Date.now()}-${tabCounter++}`;
}

export function openBrowserTab(
  tabs: UiTabsService,
  options: {
    readonly sessionId?: string;
    readonly initialUrl?: string;
  } = {},
  tabOptions?: OpenTabOptions,
): TabInstance<BrowserTabDescriptor> {
  const initialUrl = options.initialUrl ? normalizeBrowserAddress(options.initialUrl) : undefined;
  const sessionId = (options.sessionId ?? nextBrowserTabId()) as BrowserSessionId;
  const openOptions: OpenTabOptions = { keepMounted: true, ...tabOptions };
  if (!openOptions.groupId && !openOptions.split) {
    openOptions.groupId = () => {
      for (const { descriptor, tabId } of tabs.tabs.values()) {
        if (!(descriptor instanceof BrowserTabDescriptor)) continue;
        const group = tabs.groupForPanel(tabId);
        if (group) return group;
      }
    };
    openOptions.split = { direction: "right", belowWhenNarrowerThan: 640 };
  }

  return tabs.open(BrowserTabDescriptor.create({ sessionId, initialUrl }), openOptions);
}
