<!-- UI reference skill: vscode-ui; components: SettingsEditor setting item. Adaptation: workspace instructions row contributed to WorkspaceSettingsSlot. -->
<script setup lang="ts">
import { effectScope, onScopeDispose, computed, ref } from "vue";
import { UiGatewayService } from "@harness/gateway/ui";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { useOptionalService, useScope, useService } from "@harness/ui-di";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import type { Scope } from "@harness/di";
import {
  SessionInstructionsRpcContract,
  SessionInstructionsStateSyncContract,
} from "../contract.ts";

const props = defineProps<{ readonly workspaceId: WorkspaceId }>();

const workspaces = useService(UiWorkspaceManagerService);
const gateway = useOptionalService(UiGatewayService);
const localScope = useScope();
const clientScope = effectScope();
onScopeDispose(() => clientScope.stop());

const clients = new WeakMap<Scope, ReturnType<typeof createClient>>();
function createClient(scope: Scope) {
  return clientScope.run(() => ({
    sync: scope.get(StateSyncClientService).use(SessionInstructionsStateSyncContract),
    rpc: scope.get(RpcClientService).use(SessionInstructionsRpcContract),
  }))!;
}

// Instructions live on the harness that owns the workspace.
const client = computed(() => {
  const remote = workspaces.getRemoteInfo(props.workspaceId);
  const scope = remote ? gateway?.scope(remote.harnessId) : localScope;
  if (!scope) return undefined;
  let entry = clients.get(scope);
  if (!entry) clients.set(scope, (entry = createClient(scope)));
  return entry;
});

const instructions = computed(
  () => client.value?.sync.instructions.value?.[props.workspaceId] ?? "",
);
const focused = ref(false);

function update(event: Event) {
  const value = (event.target as HTMLTextAreaElement).value;
  void client.value?.rpc.set({ workspaceId: props.workspaceId, instructions: value }).catch(() => {});
}
</script>

<template>
  <div
    class="vs-setting-item vs-setting-item-multiline"
    :class="{ focused }"
    @focusin="focused = true"
    @focusout="focused = false"
  >
    <div class="vs-setting-title">
      <span class="vs-setting-category">Workspace: </span>
      <span class="vs-setting-label">Instructions</span>
    </div>
    <div class="vs-setting-description">
      Custom instructions injected into the system prompt for every conversation in this workspace
      (similar to <code>AGENTS.md</code>).
    </div>
    <div class="vs-setting-value">
      <div class="vs-setting-control vs-setting-control-multiline" @mousedown.stop>
        <textarea
          :value="instructions"
          class="vs-input vs-textarea"
          aria-label="Workspace instructions"
          rows="8"
          placeholder="Enter workspace instructions for the model…"
          @input="update"
        />
      </div>
    </div>
  </div>
</template>
