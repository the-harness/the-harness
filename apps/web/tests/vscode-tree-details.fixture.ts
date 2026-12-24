import "../src/style.css";
import "virtual:uno.css";
import { openTreeFixture } from "./vscode-tree.fixture.ts";

export { closeTreeFixture, dispatchTreeFixture } from "./vscode-tree.fixture.ts";

export function openDetailsFixture(session: string) {
  document.documentElement.style.setProperty("--vscode-charts-green", "#89d185");
  openTreeFixture(session, "width:440px;margin:32px;border:1px solid var(--border);background:var(--vscode-sideBar-background,var(--bg));");
}
