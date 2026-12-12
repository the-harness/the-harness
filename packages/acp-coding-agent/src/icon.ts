import type { AgentPresetIcon } from "@harness/agent-preset";

const acpSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2"/><path d="M4.75 6.25 7 8l-2.25 1.75"/><path d="M8.5 10h2.75"/></svg>`;

export const acpIcon: AgentPresetIcon = {
  src: `data:image/svg+xml;utf8,${encodeURIComponent(acpSvg)}`,
  monochrome: true,
};
