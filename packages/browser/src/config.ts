import { Config } from "@harness/config/configuration";
import { z } from "zod";

export type BrowserBackend = "cdp" | "proxy";

export const BrowserBackendField = Config.defineField(
  "harness:browser:backend",
  z.enum(["cdp", "proxy"]).default("proxy"),
);

export type BrowserProxyMode = "in-app" | "standalone";

export const BrowserProxyModeField = Config.defineField(
  "harness:browser:proxyMode",
  z.enum(["in-app", "standalone"]).default("in-app"),
);
