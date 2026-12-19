# @harness/ui-session-launcher

```ts
export interface LaunchSessionOptions {
  readonly prompt: string;
  readonly workspaceId?: WorkspaceId;
  readonly title?: string;
  readonly send?: boolean;
  readonly focus?: boolean;
}

export class UiSessionLauncherService {
  readonly primaryChat: ShallowRef<{ focus(options?: { atEnd?: boolean }): void } | null>; // Component ref to the primary chat panel
  focusComposer(id: SessionId): void; // Focus composer after session switch if user focus remains at trigger site
  openDraft(workspaceId?: WorkspaceId): Promise<SessionId | undefined>; // Open and focus workspace draft, ensuring scratch workspace when none is active
  launch(options: LaunchSessionOptions): Promise<SessionId | undefined>; // Create new session with prefilled prompt, switch to chat and focus composer by default (sends immediately when send is true)
}
```
