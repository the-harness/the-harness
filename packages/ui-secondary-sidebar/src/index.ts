import { inject } from "@harness/di";
import { UiStorageService } from "@harness/ui-storage";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { computed, type ComputedRef } from "reactivity";
import { z } from "zod";

export interface SecondarySidebarState {
  readonly views: readonly string[];
  readonly active: string | undefined;
  readonly visible: boolean;
}

const stateSchema = z.object({
  views: z.array(z.string()).readonly(),
  active: z.string().optional(),
  visible: z.boolean(),
});

const emptyState: SecondarySidebarState = {
  views: [],
  active: undefined,
  visible: false,
};

export class SecondarySidebarService {
  private readonly storageState: { state: SecondarySidebarState };

  constructor(workspaceId?: WorkspaceId) {
    const storage = inject(UiStorageService);
    const scoped = workspaceId ? storage.scope("workspace", workspaceId) : storage;
    this.storageState = scoped.use("core:ui-workbench:secondary-sidebar", {
      state: stateSchema.default(emptyState),
    }) as { state: SecondarySidebarState };
  }

  readonly state: ComputedRef<SecondarySidebarState> = computed(() => this.storageState.state);
  readonly views: ComputedRef<readonly string[]> = computed(() => this.storageState.state.views);
  readonly active: ComputedRef<string | undefined> = computed(() => this.storageState.state.active);
  readonly visible: ComputedRef<boolean> = computed(() => this.storageState.state.visible);

  open(id: string): void {
    const { views } = this.storageState.state;
    this.storageState.state = {
      views: views.includes(id) ? views : [...views, id],
      active: id,
      visible: true,
    };
  }

  close(id: string): void {
    const state = this.storageState.state;
    if (!state.views.includes(id)) return;
    const views = state.views.filter((view) => view !== id);
    const index = state.views.indexOf(id);
    this.storageState.state = {
      ...state,
      views,
      active: state.active === id ? views[Math.min(index, views.length - 1)] : state.active,
    };
  }

  show(): void {
    this.storageState.state = { ...this.storageState.state, visible: true };
  }

  hide(): void {
    this.storageState.state = { ...this.storageState.state, visible: false };
  }

  reset(): void {
    this.storageState.state = emptyState;
  }
}
