```ts
// Extensible interface: contribute bottom panel or section title bar actions
interface PanelHooks {
  readonly titleActions: HookSlot<string, readonly ViewTitleAction[]>; // Contribute title bar actions by panel or section id
}

class UiPanelService {
  readonly hooks: PanelHooks;
  readonly views: ComputedRef<readonly string[]>; // Ordered view IDs currently open in the bottom panel
  readonly active: ComputedRef<string | undefined>; // Active view ID in the bottom panel, if any
  readonly visible: ComputedRef<boolean>; // Whether the bottom panel is visible
  readonly revealed: ShallowRef<object | undefined>; // Ephemeral token refreshed on open() and show()
  usePanel(panel: ViewPanel): void; // Register a bottom panel view for the active EffectScope
  useSection(section: ViewSection): void; // Register a bottom panel section for the active EffectScope
  panels(): ViewPanel[]; // Registered bottom panel views with titleActions hooks applied
  sections(panelId: string): ViewSection[]; // Registered sections for panelId with titleActions hooks applied
  open(id: string): void; // Append registered view if absent, activate it, and show the panel
  close(id: string): void; // Remove view and advance active to an adjacent view if closed
  show(): void; // Show the bottom panel and refresh revealed token
  hide(): void; // Hide the bottom panel
  reset(): void; // Clear all views, active view, and hide the panel
}

const BottomPanelPart: Component<{
  inert?: boolean;
  onMenu?: (event: MouseEvent | KeyboardEvent, viewId: string) => void;
}>; // Bottom panel view part bound to UiPanelService
```
