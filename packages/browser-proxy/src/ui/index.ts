import BrowserIframeHost from "./BrowserIframeHost.vue";
import { BrowserTabDescriptor } from "./BrowserTab.ts";
import InAppBrowser from "./InAppBrowser.vue";
import StandaloneBrowser from "./StandaloneBrowser.vue";
import {
  UiBrowserService,
  useBrowserSession,
  type BrowserSessionController,
} from "./session.ts";
import {
  BrowserTabBannerSlot,
  BrowserTabToolbarSlot,
  type BrowserTabSlotProps,
} from "./slots.ts";

export {
  BrowserIframeHost,
  BrowserTabBannerSlot,
  BrowserTabDescriptor,
  BrowserTabToolbarSlot,
  InAppBrowser,
  StandaloneBrowser,
  UiBrowserService,
  useBrowserSession,
  type BrowserSessionController,
  type BrowserTabSlotProps,
};
