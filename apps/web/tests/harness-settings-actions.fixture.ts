import { createApp, h, ref } from "vue";
import type { Scope } from "@harness/di";
import type { HarnessMetadata } from "@harness/gateway";
import { UiGatewayService } from "@harness/gateway/ui";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSettingsService } from "@harness/ui-settings";
import HarnessesSettingsSection from "../../../packages/ui-workbench-shell/src/HarnessesSettingsSection.vue";
import "../src/style.css";
import "virtual:uno.css";

const harnesses = ref<HarnessMetadata[]>([
  { harnessId: "local", name: "Local Harness", kind: "local", status: "connected" },
  { harnessId: "remote-a", name: "Build server", kind: "ssh", location: "build.example.test", status: "idle" },
  { harnessId: "remote-b", name: "Review server", kind: "ssh", location: "review.example.test", status: "idle" },
]);
const notices = ref<string[]>([]);
const requests = { connect: 0, remove: 0 };
let finish: (() => void) | undefined;
let fail: (() => void) | undefined;

export function mount() {
  const gateway = {
    harnesses,
    canRemove: (kind: string) => kind === "ssh",
    async connect(harnessId: string) {
      requests.connect++;
      await new Promise<void>((resolve, reject) => {
        finish = resolve;
        fail = () => reject(new Error("Connection refused by fixture"));
      });
      harnesses.value = harnesses.value.map((item) => item.harnessId === harnessId ? { ...item, status: "connected" } : item);
    },
    async remove(harnessId: string) {
      requests.remove++;
      await new Promise<void>((resolve, reject) => {
        finish = resolve;
        fail = () => reject(new Error("Removal refused by fixture"));
      });
      harnesses.value = harnesses.value.filter((item) => item.harnessId !== harnessId);
    },
  };
  const scope = {
    get(token: unknown) {
      if (token === UiGatewayService) return gateway;
      if (token === UiSettingsService) return { open() {} };
      if (token === UiNotificationService) return { error: (message: string) => notices.value.push(message) };
      throw new Error("Unexpected fixture service");
    },
  } as unknown as Scope;
  createApp({
    setup() {
      provideScope(scope);
      return () => h("main", { style: "max-width:720px;padding:24px" }, [
        h(HarnessesSettingsSection),
        h("div", { role: "status", "aria-label": "Notifications" }, notices.value.join("\n")),
        h("button", { type: "button" }, "Outside action"),
      ]);
    },
  }).mount("#app");
}

export function counts() { return { ...requests }; }
export function resolve() { finish?.(); }
export function reject() { fail?.(); }
export function setConnecting() {
  harnesses.value = harnesses.value.map((item) => item.harnessId === "remote-a" ? { ...item, status: "connecting" } : item);
}
