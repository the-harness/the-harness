```ts
interface OutputChannelGroup {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
}

interface OutputChannel {
  readonly id: string;
  readonly name: string;
  readonly group?: OutputChannelGroup;
  readonly lines: readonly string[];
  append(value: string): void;
  appendLine(value: string): void;
  clear(): void;
}

class UiOutputService {
  readonly menu: Menu<OutputMenuContext, "clipboard" | "output">; // Context menu for output content; contributions are released with the registering scope
  readonly channels: ComputedRef<readonly OutputChannel[]>;
  readonly activeChannelId: Ref<string | null>;
  useChannel(name: string, group?: OutputChannelGroup, identity?: string): OutputChannel; // Disposed with EffectScope. Distinct identity allows same-name channels in the same group.
}

interface OutputMenuContext {
  readonly channelId: string;
  readonly selection: string; // Selection captured on open
  readonly selectAll: () => void; // Select-all action for current output view
}

// @harness/ui-output/workbench
const useOutputPanel: () => void; // Register Output bottom panel
```
