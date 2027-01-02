```ts
// @harness/browser-tools/ptc
const useBrowserPtcNamespace: () => void; // Registers the Browser PTC namespace
const useBrowserSkill: () => void; // Registers the built-in browser skill on BuiltinSkillsService

// @harness/browser-tools/setups
const useBrowserTools: () => void; // Conditionally registers browser_navigate, browser_observe, browser_act, browser_eval, browser_tabs on ToolCallService

// @harness/browser-tools/workbench
const useBrowserToolsWorkbench: () => void; // Summarize in-app browser tool actions and reveal the current chat's open tab
```
