import { spawn } from "node:child_process";
import { ConfigStoreService } from "@harness/config";
import { defineSetup, inject, type Scope } from "@harness/di";
import { BrowserBackendField, BrowserProxyModeField, type BrowserProxyMode } from "./config.ts";
import { BrowserSessionManager } from "./index.ts";

type Openers = Record<BrowserProxyMode | "cdp", (id?: string) => Promise<Scope>>;

export function openUrlInSystemBrowser(url: string): void {
  const cmd =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["cmd", "/c", "start", "", url]
        : ["xdg-open", url];
  const child = spawn(cmd[0]!, cmd.slice(1), { stdio: "ignore", detached: true });
  child.unref();
}

export const useBrowserSessionOpener = defineSetup((createOpeners: () => Openers) => {
  const config = inject(ConfigStoreService);
  const openers = createOpeners();
  inject(BrowserSessionManager).useOpener((id, options) => {
    const mode = options?.mode;
    if (mode) return openers[mode === "playwright" ? "cdp" : mode](id);
    const user = config.bucket("ui");
    if (user.get(BrowserBackendField.name) === "cdp") return openers.cdp(id);
    return user.get(BrowserProxyModeField.name) === "standalone"
      ? openers.standalone(id)
      : openers["in-app"](id);
  });
});
