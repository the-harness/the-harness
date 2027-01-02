import type { Uri } from "@harness/vscode-types";

export class VscodeEnvCompatService {
  readonly appName = "Harness";
  readonly language = typeof navigator !== "undefined" ? navigator.language : "en";

  readonly clipboard = {
    readText: async (): Promise<string> => {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        return await navigator.clipboard.readText();
      }
      return "";
    },
    writeText: async (value: string): Promise<void> => {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(value);
      }
    },
  };

  async openExternal(target: Uri | string): Promise<boolean> {
    if (typeof window !== "undefined") {
      const href = typeof target === "string" ? target : target.toString();
      // Passing "noopener" in features forces window.open() to return null per HTML spec even when the tab opens; clear opener manually so popup blocking is detectable.
      const opened = window.open(href, "_blank");
      if (opened) {
        opened.opener = null;
        return true;
      }
      return false;
    }
    return false;
  }
}
