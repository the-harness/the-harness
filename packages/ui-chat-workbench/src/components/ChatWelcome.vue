<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: Theme, Button, IconLabel, TreeView
  Adaptation: VS Code Classic Welcome two-column onboarding view with Start/Recent actions and a tree-styled diagram illustrating Workspace, Folder, and Session relationships.
-->
<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import { brand } from "@harness/brand";
import { IconButton } from "@harness/ui-components-base";
import { workspaceFolders, type Workspace } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";

const defaultWorkspaceId = brand<WorkspaceId>("default");

const props = defineProps<{
  readonly workspaces: readonly Workspace[];
  readonly activeWorkspaceId?: WorkspaceId;
  readonly workspaceHosts?: Readonly<Record<string, string>>;
  readonly startingConversation?: boolean;
  readonly loadingWorkspaces?: boolean;
  readonly hasProvider: boolean;
  readonly canCreateWorkspace: boolean;
  readonly canOpenProviders: boolean;
}>();

const providerAction = ref<HTMLButtonElement>();
watch(() => props.hasProvider, async () => {
  if (document.activeElement !== providerAction.value) return;
  await nextTick();
  if (document.activeElement === document.body) providerAction.value?.focus({ preventScroll: true });
});

const emit = defineEmits<{
  newConversation: [workspaceId?: WorkspaceId];
  createWorkspace: [];
  openWorkspace: [workspace: Workspace];
  openProviders: [];
}>();

function formatFolderSummary(workspace: Workspace): string {
  const folders = workspaceFolders(workspace);
  const first = folders[0];
  if (!first) return "No folders";
  const display = first.display;
  return folders.length > 1 ? `${display} (+${folders.length - 1})` : display;
}

function workspaceDescription(workspace: Workspace): string {
  return [
    workspace.name,
    props.workspaceHosts?.[workspace.id],
    ...workspaceFolders(workspace).map((folder) => folder.display),
  ]
    .filter(Boolean)
    .join("\n");
}
</script>

<template>
  <div class="chat-welcome">
    <div class="welcome-inner">
      <header class="welcome-header">
        <h1>Welcome to Harness</h1>
      </header>

      <div class="welcome-columns">
        <div class="welcome-left">
          <section class="welcome-section" aria-labelledby="welcome-start-heading">
            <h2 id="welcome-start-heading">Start</h2>
            <div class="welcome-action-list">
              <div v-if="!hasProvider && canOpenProviders" class="welcome-start-row">
                <button
                  ref="providerAction"
                  type="button"
                  class="welcome-start-action"
                  @click="emit('openProviders')"
                >
                  <span class="i-codicon-server welcome-action-icon" aria-hidden="true" />
                  <span class="welcome-action-label">Model providers</span>
                </button>
              </div>

              <div v-if="canCreateWorkspace" class="welcome-start-row">
                <button
                  type="button"
                  class="welcome-start-action"
                  :disabled="!hasProvider"
                  @click="emit('createWorkspace')"
                >
                  <span class="i-codicon-folder-library welcome-action-icon" aria-hidden="true" />
                  <span class="welcome-action-label">Create workspace</span>
                </button>
              </div>

              <div class="welcome-start-row">
                <button
                  type="button"
                  class="welcome-start-action"
                  :disabled="!hasProvider"
                  title="Start a conversation in the Scratch workspace"
                  :aria-disabled="startingConversation || undefined"
                  @click="!startingConversation && emit('newConversation', defaultWorkspaceId)"
                >
                  <span class="i-codicon-new-session welcome-action-icon" aria-hidden="true" />
                  <span class="welcome-action-label">{{ startingConversation ? "Starting conversation…" : "New conversation" }}</span>
                </button>
              </div>

              <div v-if="hasProvider && canOpenProviders" class="welcome-start-row">
                <button
                  ref="providerAction"
                  type="button"
                  class="welcome-start-action"
                  @click="emit('openProviders')"
                >
                  <span class="i-codicon-server welcome-action-icon" aria-hidden="true" />
                  <span class="welcome-action-label">Model providers</span>
                </button>
              </div>
            </div>
          </section>

          <section class="welcome-section" aria-labelledby="welcome-workspaces-heading">
            <h2 id="welcome-workspaces-heading">Workspaces</h2>
            <ul v-if="workspaces.length" class="welcome-recent-list">
              <li
                v-for="workspace in workspaces"
                :key="workspace.id"
                class="welcome-recent-item"
                :class="{ 'is-active': workspace.id === activeWorkspaceId }"
              >
                <button
                  type="button"
                  class="welcome-recent-open"
                  :aria-current="workspace.id === activeWorkspaceId ? 'true' : undefined"
                  :title="`Open workspace settings for ${workspaceDescription(workspace)}`"
                  :aria-label="`Open workspace settings for ${workspaceDescription(workspace)}`"
                  @click="emit('openWorkspace', workspace)"
                >
                  <span class="i-codicon-folder-library welcome-recent-icon" aria-hidden="true" />
                  <span class="welcome-recent-name">{{ workspace.name }}</span>
                  <span v-if="workspaceHosts?.[workspace.id]" class="welcome-recent-host">{{ workspaceHosts[workspace.id] }}</span>
                  <span class="welcome-recent-path">{{ formatFolderSummary(workspace) }}</span>
                </button>
                <IconButton
                  class="welcome-recent-add"
                  icon="i-codicon-new-session"
                  :label="`New conversation in ${workspaceDescription(workspace)}`"
                  :title="`New conversation in ${workspaceDescription(workspace)}`"
                  @click="emit('newConversation', workspace.id)"
                />
              </li>
            </ul>
            <p v-else-if="loadingWorkspaces" class="welcome-recent-empty" role="status">Loading workspaces…</p>
            <p v-else class="welcome-recent-empty">No workspaces yet.</p>
          </section>
        </div>

        <section class="welcome-right" aria-labelledby="welcome-concept-heading">
          <h2 id="welcome-concept-heading">Workspace &amp; Sessions</h2>
          <div class="concept-card">
            <div class="hierarchy-diagram" aria-label="Workspace, folder, and session structure">
              <div class="diagram-workspace-row">
                <span class="i-codicon-chevron-down diagram-chevron" aria-hidden="true" />
                <span class="i-codicon-folder-library diagram-workspace-icon" aria-hidden="true" />
                <span class="diagram-node-title">Workspace</span>
              </div>

              <div class="diagram-branch">
                <div class="diagram-tree-node diagram-folders-box">
                  <div class="diagram-folders-header">
                    <span class="i-codicon-root-folder diagram-folder-root-icon" aria-hidden="true" />
                    <span class="diagram-folders-title">Folders</span>
                    <span class="diagram-badge">1 : N</span>
                    <span class="diagram-folders-sub">directories on disk</span>
                  </div>
                  <div class="diagram-folder-chips">
                    <span class="diagram-chip">
                      <span class="i-codicon-folder" aria-hidden="true" />
                      <span>app/</span>
                    </span>
                    <span class="diagram-chip">
                      <span class="i-codicon-folder" aria-hidden="true" />
                      <span>shared-lib/</span>
                    </span>
                    <span class="diagram-chip is-muted">+ more</span>
                  </div>
                </div>

                <div class="diagram-sessions">
                  <div class="diagram-tree-node diagram-session-row">
                    <span class="i-codicon-chat-sparkle diagram-session-icon" aria-hidden="true" />
                    <span class="diagram-session-name">Session 1</span>
                  </div>
                  <div class="diagram-tree-node diagram-session-row">
                    <span class="i-codicon-chat-sparkle diagram-session-icon" aria-hidden="true" />
                    <span class="diagram-session-name">Session 2</span>
                  </div>
                </div>
              </div>
            </div>

            <div class="concept-steps">
              <div class="concept-step">
                <span class="i-codicon-folder-library concept-step-icon" aria-hidden="true" />
                <div class="concept-step-copy">
                  <strong>Workspace ↔ Folder</strong>
                  <p>Binds 1+ folders, instructions, and a default agent.</p>
                </div>
              </div>
              <div class="concept-step">
                <span class="i-codicon-chat-sparkle concept-step-icon" aria-hidden="true" />
                <div class="concept-step-copy">
                  <strong>Workspace → Session</strong>
                  <p>Independent chats sharing the workspace’s folders.</p>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.chat-welcome {
  flex: 1;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  container-type: inline-size;
  color: var(--fg);
}

.welcome-inner {
  width: 100%;
  max-width: 860px;
  margin: auto;
  padding: clamp(24px, 5cqh, 48px) clamp(18px, 4.5cqw, 48px) 36px;
  display: flex;
  flex-direction: column;
  gap: 28px;
}

.welcome-header h1 {
  margin: 0;
  color: var(--strong);
  font-size: 26px;
  font-weight: 400;
  line-height: 1.25;
  letter-spacing: -0.01em;
}

.welcome-columns {
  display: grid;
  grid-template-columns: minmax(220px, 0.92fr) minmax(300px, 1.35fr);
  gap: 28px 44px;
  align-items: start;
}

.welcome-left {
  display: flex;
  flex-direction: column;
  gap: 24px;
  min-width: 0;
}

.welcome-section h2,
.welcome-right h2 {
  margin: 0 0 10px;
  color: var(--strong);
  font-size: 16px;
  font-weight: 400;
  line-height: 1.35;
}

.welcome-action-list {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
}

.welcome-start-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  max-width: 100%;
}

.welcome-start-action {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: 100%;
  padding: 3px 0;
  border-radius: 2px;
  color: var(--accent);
  font-size: 13px;
  line-height: 18px;
  text-align: left;
}

.welcome-start-action:hover:not(:disabled),
.welcome-start-action:active:not(:disabled) {
  color: color-mix(in srgb, var(--accent) 82%, var(--strong));
}

.welcome-start-action:disabled {
  color: var(--subtle);
  opacity: 0.7;
  cursor: default;
}

.welcome-start-action[aria-disabled="true"] {
  opacity: 0.6;
  cursor: default;
}

.welcome-action-icon {
  flex: none;
  font-size: 16px;
}

.welcome-recent-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.welcome-recent-item {
  display: flex;
  align-items: center;
  gap: 4px;
}

.welcome-recent-open {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 2px 2px 2px 0;
  border-radius: 2px;
  text-align: left;
  font-size: 13px;
  line-height: 18px;
}

.welcome-recent-icon {
  flex: none;
  font-size: 15px;
  color: var(--muted);
}

.welcome-recent-item.is-active .welcome-recent-icon {
  color: var(--accent);
}

.welcome-recent-name {
  flex: 0 0 auto;
  max-width: 58%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--accent);
}

.welcome-recent-item.is-active .welcome-recent-name {
  font-weight: 600;
}

.welcome-recent-open:hover .welcome-recent-name,
.welcome-recent-open:active .welcome-recent-name {
  color: color-mix(in srgb, var(--accent) 82%, var(--strong));
  text-decoration: underline;
}

.welcome-recent-path {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
  font-size: 12px;
}

.welcome-recent-host {
  flex: 0 1 auto;
  max-width: 40%;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg);
  font-size: 12px;
}

.welcome-recent-add {
  opacity: 0;
  transition: opacity 100ms ease;
}

.welcome-recent-item:hover .welcome-recent-add,
.welcome-recent-item:focus-within .welcome-recent-add {
  opacity: 1;
}

@media (hover: none), (pointer: coarse) {
  .welcome-recent-add {
    opacity: 1;
  }
}

.welcome-recent-empty {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
}

.welcome-right {
  min-width: 0;
}

.concept-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.hierarchy-diagram {
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 12px 14px;
}

.diagram-workspace-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 22px;
}

.diagram-chevron {
  font-size: 12px;
  color: var(--muted);
  flex: none;
}

.diagram-workspace-icon {
  font-size: 15px;
  color: var(--accent);
  flex: none;
}

.diagram-node-title {
  color: var(--strong);
  font-size: 13px;
  font-weight: 550;
}

.diagram-badge {
  display: inline-flex;
  align-items: center;
  padding: 0 6px;
  height: 17px;
  border-radius: 3px;
  background: var(--raised);
  border: 1px solid var(--border);
  color: var(--muted);
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.02em;
  flex: none;
}

.diagram-branch {
  margin-left: 6px;
  margin-top: 6px;
  padding-left: 16px;
  border-left: 1px solid var(--control-border);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.diagram-tree-node {
  position: relative;
}

.diagram-tree-node::before {
  content: "";
  position: absolute;
  left: -16px;
  top: 12px;
  width: 12px;
  height: 1px;
  background: var(--control-border);
}

.diagram-folders-box {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.diagram-folders-header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.diagram-folder-root-icon {
  font-size: 14px;
  color: var(--fg);
  flex: none;
}

.diagram-folders-title {
  color: var(--strong);
  font-size: 12px;
  font-weight: 500;
}

.diagram-folders-sub {
  color: var(--muted);
  font-size: 11px;
}

.diagram-folder-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.diagram-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px;
  border-radius: 3px;
  background: var(--raised);
  border: 1px solid var(--control-border);
  color: var(--fg);
  font-family: "SF Mono", Monaco, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 16px;
}

.diagram-chip .i-codicon-folder {
  font-size: 12px;
  color: var(--muted);
}

.diagram-chip.is-muted {
  border-style: dashed;
  background: transparent;
  color: var(--muted);
}

.diagram-sessions {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.diagram-session-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-height: 24px;
  padding: 2px 6px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--hover) 55%, transparent);
}

.diagram-session-icon {
  font-size: 14px;
  color: var(--accent);
  flex: none;
}

.diagram-session-name {
  color: var(--strong);
  font-size: 12px;
  font-weight: 500;
}

.concept-steps {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.concept-step {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.concept-step-icon {
  flex: none;
  margin-top: 2px;
  font-size: 15px;
  color: var(--accent);
}

.concept-step-copy {
  flex: 1;
  min-width: 0;
}

.concept-step-copy strong {
  display: block;
  color: var(--strong);
  font-size: 12px;
  font-weight: 550;
  line-height: 1.35;
}

.concept-step-copy p {
  margin: 2px 0 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.45;
}

@container (max-width: 680px) {
  .welcome-columns {
    grid-template-columns: 1fr;
    gap: 24px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .welcome-recent-add {
    transition: none;
  }
}
</style>
