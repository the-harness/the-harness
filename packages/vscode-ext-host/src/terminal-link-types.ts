import type { TerminalTab } from "@harness/ui-terminal";

export const nativeTerminalPrefix = "ui-terminal:";

export type LinkTerminal = Pick<TerminalTab, "id" | "title" | "cwd" | "pid" | "exited" | "exitCode"> & {
  readonly extensionId?: string;
  readonly isInteractedWith?: boolean;
};

export interface TerminalLinkDescriptor {
  readonly id: number;
  readonly startIndex: number;
  readonly length: number;
  readonly tooltip?: string;
}
