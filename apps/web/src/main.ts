import { createApp } from "vue";
import "virtual:uno.css";
import "./style.css";
import Root from "./Root.vue";

if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
}

createApp(Root).mount("#app");
