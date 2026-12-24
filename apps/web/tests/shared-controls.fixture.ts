import { createApp, h, ref } from "vue";
import { Notice } from "../../../packages/ui-components-base/src/index.ts";
import BashToolView from "../../../packages/ui-components-tools/src/BashToolView.vue";
import "virtual:uno.css";
import "../src/style.css";
import "../../../packages/chat-transcript/src/chat.css";

const output = ref(Array.from({length: 80}, (_, i) => `Output line ${i}`).join("\n"));
const status = ref<"running" | "ok">("running");
let notice: { focus(): void } | null = null;
export function finish() { output.value += "\nFINAL RESULT"; status.value = "ok"; }
export function focusNotice() { notice?.focus(); }
export function mount() {
  createApp({render: () => h("main", {style:"width:360px;padding:24px"}, [
    h("h2", "Shared controls"),
    h(Notice, {ref: (value: unknown) => { notice = value as typeof notice; }}, () => "Connection restored"),
    h(BashToolView, {command:"build", output:output.value, status:status.value}),
  ])}).mount("#app");
}
