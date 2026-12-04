```ts
interface SecondarySidebarState {
  readonly views: readonly string[];
  readonly active: string | undefined;
  readonly visible: boolean;
}

class SecondarySidebarService {
  constructor(workspaceId?: string);
  readonly state: SecondarySidebarState;
  readonly views: readonly string[];
  readonly active: string | undefined;
  readonly visible: boolean;
  open(id: string): void;
  close(id: string): void;
  show(): void;
  hide(): void;
  reset(): void;
}
```
