<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: SettingsEditor, List, Toolbar. Adaptation: Global settings MCP servers list with live status, enable/disable switch, OAuth sign-in, and tool/resource/prompt inspection. -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, shallowRef, useTemplateRef } from "vue";
import type { McpServerSnapshot, McpServerStatus } from "../../contract.ts";
import { Button, IconButton, Notice, Switch } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSettingsService } from "@harness/ui-settings";
import { UiMcpService } from "../service.ts";
import McpServerEditor from "./McpServerEditor.vue";

type Page =
  | { readonly kind: "list" }
  | { readonly kind: "create" }
  | { readonly kind: "edit"; readonly server: McpServerSnapshot };

const mcp = useService(UiMcpService);
const notifications = useService(UiNotificationService);
const settings = useService(UiSettingsService);

const root = useTemplateRef("root");
const heading = useTemplateRef("heading");
const page = shallowRef<Page>({ kind: "list" });
const editorBusy = shallowRef(false);
const expandedIds = shallowRef<ReadonlySet<string>>(new Set());

const servers = computed(() => mcp.servers.value);

function isFocusedCategory() {
  return Boolean(root.value?.closest(".settings-providers-only"));
}

function navigate(next: Page) {
  if (editorBusy.value) return;
  if (next.kind !== "list" && root.value && !isFocusedCategory()) {
    settings.open("mcp");
  }
  page.value = next;
  void nextTick(() => heading.value?.focus());
}

function toggleExpanded(id: string) {
  const next = new Set(expandedIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expandedIds.value = next;
}

function statusLabel(status: McpServerStatus): string {
  switch (status) {
    case "connected":
      return "Connected";
    case "connecting":
      return "Connecting…";
    case "needs_auth":
      return "Sign in required";
    case "failed":
      return "Failed";
    case "disabled":
      return "Disabled";
    case "disconnected":
      return "Disconnected";
  }
}

function sourceLabel(source: McpServerSnapshot["source"]): string {
  switch (source) {
    case "configured":
      return "Configured";
    case "project":
      return "Project";
    case "user":
      return "User";
    case "extension":
      return "Extension";
    case "runtime":
      return "Runtime";
  }
}

function saved(server: McpServerSnapshot) {
  editorBusy.value = false;
  navigate({ kind: "list" });
  notifications.success(`${server.name} saved`);
}

function removed(server: McpServerSnapshot) {
  editorBusy.value = false;
  navigate({ kind: "list" });
  notifications.success(`${server.name} deleted`);
}

function refreshIfAuthPending() {
  if (mcp.servers.value.some((s) => s.authStatus === "oauth_pending")) {
    void mcp.refresh();
  }
}

onMounted(() => {
  window.addEventListener("focus", refreshIfAuthPending);
  document.addEventListener("visibilitychange", refreshIfAuthPending);
});

onBeforeUnmount(() => {
  window.removeEventListener("focus", refreshIfAuthPending);
  document.removeEventListener("visibilitychange", refreshIfAuthPending);
});
</script>

<template>
  <section ref="root" class="mcp-settings" aria-label="MCP servers">
    <header class="mcp-page-heading">
      <IconButton
        v-if="page.kind !== 'list'"
        icon="i-codicon-arrow-left"
        label="Back to MCP servers"
        :disabled="editorBusy"
        @click="navigate({ kind: 'list' })"
      />
      <div class="mcp-heading-copy">
        <h3 ref="heading" tabindex="-1">
          {{
            page.kind === "create"
              ? "Add MCP Server"
              : page.kind === "edit"
                ? page.server.name
                : "MCP Servers"
          }}
        </h3>
      </div>
      <template v-if="page.kind === 'list'">
        <IconButton
          icon="i-codicon-refresh"
          label="Refresh MCP servers"
          :disabled="mcp.loading.value"
          @click="mcp.refresh()"
        />
        <Button variant="primary" @click="navigate({ kind: 'create' })">
          <span class="i-codicon-add" aria-hidden="true" />
          Add Server
        </Button>
      </template>
    </header>

    <template v-if="page.kind === 'list'">
      <Notice v-if="mcp.error.value" severity="error" variant="banner" class="mcp-error">
        {{ mcp.error.value }}
        <template #actions>
          <Button :disabled="mcp.loading.value" @click="mcp.refresh()">Retry</Button>
        </template>
      </Notice>

      <p v-if="mcp.loading.value && !mcp.loaded.value" role="status" class="mcp-muted">Loading…</p>

      <template v-else-if="servers.length">
        <ul class="mcp-list">
          <li v-for="server in servers" :key="server.id" class="mcp-item">
            <div class="mcp-row">
              <button
                type="button"
                class="mcp-row-toggle"
                :aria-expanded="expandedIds.has(server.id)"
                @click="toggleExpanded(server.id)"
              >
                <span
                  class="mcp-chevron"
                  :class="expandedIds.has(server.id) ? 'i-codicon-chevron-down' : 'i-codicon-chevron-right'"
                  aria-hidden="true"
                />
                <span class="mcp-status-dot" :data-status="server.status" aria-hidden="true" />
                <span class="mcp-row-main">
                  <span class="mcp-row-title">
                    <strong>{{ server.name }}</strong>
                    <span class="mcp-badge">{{ server.transport }}</span>
                    <span v-if="server.source !== 'configured'" class="mcp-badge">
                      {{ sourceLabel(server.source) }}
                    </span>
                  </span>
                  <span class="mcp-muted mcp-row-sub">
                    {{ statusLabel(server.status) }}
                    <template v-if="server.status === 'connected'">
                      · {{ server.tools.length }} {{ server.tools.length === 1 ? "tool" : "tools" }}
                      <template v-if="server.resourcesCount">
                        · {{ server.resourcesCount }} resources
                      </template>
                      <template v-if="server.promptsCount">
                        · {{ server.promptsCount }} prompts
                      </template>
                    </template>
                    <template v-else-if="server.transport === 'stdio' && server.command">
                      · {{ server.command }}
                    </template>
                    <template v-else-if="server.url">
                      · {{ server.url }}
                    </template>
                  </span>
                </span>
              </button>

              <div class="mcp-row-actions">
                <template v-if="server.authStatus === 'oauth_pending'">
                  <span role="status" class="mcp-muted">Waiting for authorization</span>
                  <a
                    v-if="mcp.authUrls.value.has(server.id)"
                    class="mcp-auth-link"
                    :href="mcp.authUrls.value.get(server.id)"
                    target="_blank"
                    rel="noopener noreferrer"
                  >Continue sign in</a>
                  <Button
                    variant="text"
                    :disabled="mcp.busyIds.value.has(server.id)"
                    @click="mcp.cancelOAuth(server.id)"
                  >Cancel sign in</Button>
                </template>
                <Button
                  v-else-if="server.status === 'needs_auth' || server.authStatus === 'oauth_needed'"
                  variant="primary"
                  :disabled="mcp.busyIds.value.has(server.id)"
                  @click="mcp.beginOAuth(server.id)"
                >
                  Sign in
                </Button>
                <Button
                  v-else-if="server.authStatus === 'oauth_connected'"
                  variant="text"
                  :disabled="mcp.busyIds.value.has(server.id)"
                  @click="mcp.signOutOAuth(server.id)"
                >
                  Sign out
                </Button>
                <IconButton
                  v-if="server.enabled && (server.status === 'connected' || server.status === 'failed' || server.status === 'disconnected')"
                  :icon="server.status === 'connected' ? 'i-codicon-debug-restart' : 'i-codicon-plug'"
                  :label="server.status === 'connected' ? 'Reconnect' : 'Connect'"
                  :disabled="mcp.busyIds.value.has(server.id)"
                  @click="server.status === 'connected' ? mcp.reconnect(server.id) : mcp.connect(server.id)"
                />
                <IconButton
                  v-if="!server.readonly"
                  icon="i-codicon-edit"
                  label="Edit server"
                  :disabled="mcp.busyIds.value.has(server.id)"
                  @click="navigate({ kind: 'edit', server })"
                />
                <Switch
                  :model-value="server.enabled"
                  :disabled="mcp.busyIds.value.has(server.id)"
                  :aria-label="`Toggle ${server.name}`"
                  @update:model-value="(val: boolean) => mcp.setEnabled(server.id, val)"
                />
              </div>
            </div>

            <div v-if="expandedIds.has(server.id)" class="mcp-details">
              <Notice v-if="server.error" severity="error" variant="inline" class="mcp-detail-error">
                {{ server.error }}
              </Notice>
              <div v-if="server.tools.length" class="mcp-tools-list">
                <div class="mcp-details-title">Tools ({{ server.tools.length }})</div>
                <div v-for="tool in server.tools" :key="tool.qualifiedName" class="mcp-tool-item">
                  <code>{{ tool.rawName }}</code>
                  <span v-if="tool.enabled === false" class="mcp-badge">disabled</span>
                  <span v-if="tool.description" class="mcp-muted">{{ tool.description }}</span>
                </div>
              </div>
              <p v-else class="mcp-muted">No tools discovered.</p>
            </div>
          </li>
        </ul>
      </template>

      <p v-else-if="!mcp.error.value" class="mcp-empty">
        No MCP servers configured. Add a server or place a <code>.mcp.json</code> file in your workspace.
      </p>
    </template>

    <McpServerEditor
      v-else
      :key="page.kind === 'edit' ? (page.server.revision ?? page.server.id) : 'create'"
      :server="page.kind === 'edit' ? page.server : undefined"
      @cancel="navigate({ kind: 'list' })"
      @saved="saved"
      @removed="removed"
      @busy-change="editorBusy = $event"
    />
  </section>
</template>

<style scoped>
.mcp-settings {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  color: var(--fg);
  padding: 4px 12px 10px;
}
.mcp-page-heading {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  margin-bottom: 14px;
}
.mcp-heading-copy {
  flex: 1;
  min-width: 0;
}
.mcp-heading-copy h3 {
  margin: 0;
  color: var(--strong);
  font-size: 17px;
  font-weight: 600;
  line-height: 24px;
  overflow-wrap: anywhere;
}
.mcp-heading-copy h3:focus {
  outline: none;
}
.mcp-list {
  margin: 0;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 4px;
  list-style: none;
}
.mcp-item + .mcp-item {
  border-top: 1px solid var(--border);
}
.mcp-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
}
.mcp-row-toggle {
  display: flex;
  flex: 1 1 200px;
  min-width: 0;
  align-items: center;
  gap: 8px;
  text-align: start;
  padding: 2px 0;
}
.mcp-row-toggle:hover {
  opacity: 0.9;
}
.mcp-chevron {
  font-size: 14px;
  color: var(--muted);
  flex: none;
}
.mcp-status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
  background: var(--muted);
}
.mcp-status-dot[data-status="connected"] {
  background: var(--success, #3fb950);
}
.mcp-status-dot[data-status="connecting"] {
  background: var(--accent, #007acc);
}
.mcp-status-dot[data-status="needs_auth"] {
  background: var(--warning, #d29922);
}
.mcp-status-dot[data-status="failed"] {
  background: var(--error, #f14c4c);
}
.mcp-row-main {
  display: grid;
  flex: 1;
  min-width: 0;
  gap: 2px;
}
.mcp-row-title {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.mcp-row-title strong {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--strong);
  font-weight: 600;
}
.mcp-row-sub {
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mcp-badge {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 3px;
  border: 1px solid var(--border);
  color: var(--muted);
}
.mcp-row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  flex: 0 1 auto;
  max-width: 100%;
  margin-inline-start: auto;
}
.mcp-auth-link {
  color: var(--accent);
}
.mcp-details {
  padding: 8px 12px 12px 32px;
  border-top: 1px solid var(--border);
  background: var(--hover);
  user-select: text;
  -webkit-user-select: text;
  display: grid;
  gap: 8px;
}
.mcp-details-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
}
.mcp-tools-list {
  display: grid;
  gap: 6px;
}
.mcp-tool-item {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.mcp-tool-item code {
  min-width: 0;
  color: var(--strong);
  font-family: var(--font-mono, monospace);
}
.mcp-empty {
  margin: 0;
  padding: 14px 12px;
  border: 1px dashed var(--border);
  border-radius: 4px;
  color: var(--muted);
}
.mcp-muted {
  color: var(--muted);
}
.mcp-error {
  margin-bottom: 12px;
}
</style>
