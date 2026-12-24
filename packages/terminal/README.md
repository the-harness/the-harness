# `@harness/terminal`

```ts
export interface CreateTerminalOptions {
  cwd?: string;
  shell?: string;
  args?: string[];
  env?: Record<string, string | null | undefined>; // null removes an inherited variable.
  strictEnv?: boolean; // Use the supplied environment when starting the PTY.
  cols?: number;
  rows?: number;
  title?: string;
}

export interface TerminalInfo {
  id: string;
  title: string;
  cwd: string;
  pid: number;
  cols: number;
  rows: number;
  exited: boolean;
  exitCode: number | null;
  createdAt: number;
  isInteractedWith: boolean; // True after data is sent to the PTY.
}

export interface TerminalListener {
  // Extensible interface: consumes real PTY events and terminal removal events.
  onData(data: string): void;
  onExit?(exitCode: number): void;
  onClose?(): void; // Fires when the terminal is removed from the inventory.
  onResize?(cols: number, rows: number): void;
  onStateChange?(state: { isInteractedWith: boolean }): void;
}

export class TerminalService {
  list(): TerminalInfo[];
  get(id: string): TerminalInfo | undefined;
  ensureDefault(options?: Pick<CreateTerminalOptions, "cwd">): Promise<TerminalInfo>; // Joins backend default creation while inventory is empty.
  create(options?: CreateTerminalOptions): Promise<TerminalInfo>;
  attach(id: string, listener: TerminalListener): TerminalAttachment | undefined;
  write(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  kill(id: string): boolean;
  dispose(): void;
  streamEvents(id: string, signal?: AbortSignal): AsyncGenerator<TerminalEvent>;
}

export const TerminalRpcContract: RpcContract<{
  list: CallEndpoint<ZodVoid, ZodType<TerminalInfo[]>>;
  ensureDefault: CallEndpoint<ZodOptional<ZodType<{ cwd?: string }>>, ZodType<TerminalInfo>>;
  create: CallEndpoint<ZodType<CreateTerminalOptions>, ZodType<TerminalInfo>>;
  write: CallEndpoint<ZodType<{ id: string; data: string }>, ZodBoolean>;
  resize: CallEndpoint<ZodType<{ id: string; cols: number; rows: number }>, ZodVoid>;
  kill: CallEndpoint<ZodType<{ id: string }>, ZodBoolean>;
}>;

export type TerminalEvent =
  | { type: "snapshot"; info: TerminalInfo; data: string }
  | { type: "data"; data: string }
  | { type: "exit"; exitCode: number }
  | { type: "resize"; cols: number; rows: number }
  | { type: "state"; state: { isInteractedWith: boolean } }
  | { type: "removed" }
  | { type: "missing" };

export const TerminalStreamContract: StreamContract<{
  events: StreamChannel<ZodType<{ id: string }>, ZodType<TerminalEvent>>;
}>;

// @harness/terminal/setups
export function useTerminalRpcHandlers(): void; // Registers terminal RPC handlers in the current scope.
export function useTerminalStreamHandlers(): void; // Registers the PTY event stream in the current scope.
```

```ts
interface TerminalLink {
  readonly startIndex: number;
  readonly length: number;
  readonly tooltip?: string;
  activate(): void;
}

type TerminalLinkProvider = (terminal: TerminalTab, line: string, signal: AbortSignal) => Promise<readonly TerminalLink[]>;
type TerminalLinkSource = (terminalId: string, line: string, signal: AbortSignal) => Promise<readonly TerminalLink[]>;

export interface TerminalMenuContext {
  readonly terminal?: TerminalTab;
  readonly area: "content" | "tab" | "panel";
  readonly selection: string;
  readonly instance?: {
    paste(text: string): void;
    selectAll(): void;
    openSearch(): void;
    clear(): void;
  };
  readonly showTabs: boolean;
  readonly create: () => Promise<void>;
  readonly focus: () => void;
  readonly kill: () => Promise<void>;
  readonly toggleTabs: () => void;
}

declare const TerminalPanel: DefineComponent<{
  initialFocus?: Element | null; // Focus origin captured before lazy loading; defaults to the active element on mount.
  onEmptyFocus?: () => void; // Requests header focus after removing the last focused terminal.
}>;

declare const panel: { // Template ref to TerminalPanel.
  createTerminal(): Promise<void>; // Focuses the new shell if focus is still on the initiating control.
};

export class UiTerminalService {
  readonly menu: Menu<TerminalMenuContext, "navigation" | "clipboard" | "buffer" | "terminate" | "view">; // Scoped terminal menu contributions.
  readonly terminals: TerminalTab[];
  readonly activeId: Ref<string | null>;
  readonly showTabs: Ref<boolean>;
  readonly narrowTabs: Ref<boolean>;
  readonly loading: Ref<boolean>;
  readonly error: Ref<string | null>;
  observe(
    id: string,
    listener: {
      onData(data: string): void;
      onExit(exitCode?: number): void;
      onClose?(): void; // Fires when a running terminal is removed.
      onStateChange?(state: { isInteractedWith: boolean }): void;
      onError?(error: Error): void;
    },
  ): { dispose(): void }; // Observes the real PTY even without a mounted terminal panel.
  events(id: string, signal?: AbortSignal): AsyncIterable<TerminalEvent>; // Streams the initial snapshot and subsequent PTY events.
  onDidExit(listener: (event: { id: string; exitCode?: number }) => void): { dispose(): void };
  registerLinkProvider(provider: TerminalLinkProvider): () => void; // Adds a provider and returns its unregister function.
  readonly provideLinks: TerminalLinkSource; // Queries the current terminal output line.
  refresh(): Promise<void>;
  ensureDefaultTerminal(): Promise<void>; // Joins automatic creation while the inventory is empty.
  create(options?: {
    cwd?: string;
    env?: Record<string, string | null>;
    strictEnv?: boolean;
    shell?: string;
    args?: string[];
    cols?: number;
    rows?: number;
    title?: string;
  }): Promise<TerminalTab | null>;
  kill(id: string): Promise<void>;
  select(id: string): void;
  write(id: string, data: string): Promise<void>; // Sends actual PTY input with or without a mounted terminal panel.
  resize(id: string, cols: number, rows: number): Promise<void>;
  markExited(id: string, exitCode: number): void;
}

// @harness/terminal/workbench
export function useTerminalHeaderTitleSlot(): void; // Registers active terminal title in narrow tab mode.
export function useTerminalPanel(): void; // Registers the Terminal workbench panel.
```
