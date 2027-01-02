import { createApp, h, ref } from "vue";
import AcpAgentEditor from "../../../packages/configured-acp-agents/src/ui/AcpAgentEditor.vue";
import "virtual:uno.css";
import "../src/style.css";
const saved = ref("");
createApp({ setup: () => () => h("main", { style: "max-width:600px;padding:24px" }, [
 h("h1", "ACP agent configuration"),
 h(AcpAgentEditor, { agent: { id: "custom", name: "Custom agent", command: "agent", args: ["  preserve spaces  "], env: { TOKEN: "  secret  " }, permissionMode: "ask", revision: "1" }, onSave: (value: unknown) => { saved.value = JSON.stringify(value); } }),
 h("pre", { "aria-label": "Saved configuration", style: "white-space:pre-wrap;margin-top:20px" }, saved.value || "Save Changes to inspect the actual submitted configuration."),
]) }).mount("#app");
