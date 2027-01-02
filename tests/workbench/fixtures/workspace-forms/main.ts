import { createApp, h } from "vue";
import WorkspacePanel from "/packages/ui-workspace-settings/src/panels/WorkspacePanel.vue";
import { fixture } from "./mock.ts";
import "virtual:uno.css";
import "/apps/web/src/style.css";

Object.assign(window, { fixture });
createApp({ render: () => h(WorkspacePanel) }).mount("#app");
