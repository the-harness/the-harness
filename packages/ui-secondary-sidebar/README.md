```ts
interface SecondarySidebarState {
  readonly views: readonly string[];
  readonly active: string | undefined;
  readonly visible: boolean;
}

class SecondarySidebarService {
  constructor(workspaceId?: WorkspaceId);
  readonly state: ComputedRef<SecondarySidebarState>;
  readonly views: ComputedRef<readonly string[]>;
  readonly active: ComputedRef<string | undefined>;
  readonly visible: ComputedRef<boolean>;
  open(id: string): void;
  close(id: string): void;
  show(): void;
  hide(): void;
  reset(): void;
}
```
