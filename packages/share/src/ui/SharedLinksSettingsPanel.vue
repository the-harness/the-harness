<script setup lang="ts">
import { ExpiresAtAccessConstraint } from "@harness/access";
import { SessionPromptCapability } from "@harness/session-manager/access";
import { Button } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { computed, reactive } from "vue";
import type { ShareId, ShareRecord } from "../types.ts";
import { UiShareService } from "../ui.ts";

const shareService = useService(UiShareService);
const notifications = useService(UiNotificationService);

const transportsWithSettings = computed(() =>
  shareService.transports.value.filter((transport) => transport.settingsComponent),
);
const shares = computed(() => shareService.shares.value);
const revoking = reactive(new Set<ShareId>());

function isPromptable(share: ShareRecord): boolean {
  return share.grants.some((grant) =>
    grant.capabilities.some((cap) => cap instanceof SessionPromptCapability),
  );
}

function formatTimestamp(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function describeExpiry(share: ShareRecord): string {
  for (const grant of share.grants) {
    for (const constraint of grant.constraints ?? []) {
      if (constraint instanceof ExpiresAtAccessConstraint) {
        return constraint.expiresAt <= Date.now()
          ? "Expired"
          : `Expires ${formatTimestamp(constraint.expiresAt)}`;
      }
    }
  }
  return "No expiration";
}

async function revokeShare(id: ShareId): Promise<void> {
  if (revoking.has(id)) return;
  revoking.add(id);
  try {
    await shareService.revoke(id);
  } catch (error) {
    notifications.error(error instanceof Error ? error.message : "Could not revoke share link.");
  } finally {
    revoking.delete(id);
  }
}
</script>

<template>
  <div class="shared-links-panel">
    <section
      v-for="transport in transportsWithSettings"
      :key="transport.id"
      class="shared-section"
    >
      <component :is="transport.settingsComponent" />
    </section>

    <section class="shared-section">
      <header class="shared-header">
        <div class="shared-header-text">
          <div class="shared-title-row">
            <h3>Active Share Links</h3>
            <span v-if="shares.length" class="shared-count">{{ shares.length }}</span>
          </div>
          <p class="shared-subtitle">
            Revoking a link immediately disconnects active viewers using it.
          </p>
        </div>
      </header>

      <p v-if="!shares.length" class="shared-empty">
        No active share links. Right-click a conversation in the Sessions panel and choose “Share conversation…”.
      </p>

      <ul v-else class="shared-list" role="list">
        <li v-for="share in shares" :key="share.id" class="shared-row">
          <div class="shared-row-main">
            <div class="shared-row-title">
              <span>{{ share.label || `Share ${share.id}` }}</span>
              <span class="shared-badge">
                {{ isPromptable(share) ? "Can send messages" : "Read-only" }}
              </span>
            </div>
            <div class="shared-row-meta">
              {{ describeExpiry(share) }} · Created {{ formatTimestamp(share.createdAt) }}
            </div>
          </div>
          <div class="shared-row-actions">
            <Button
              variant="secondary"
              :disabled="revoking.has(share.id)"
              @click="revokeShare(share.id)"
            >
              {{ revoking.has(share.id) ? "Revoking…" : "Revoke" }}
            </Button>
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.shared-links-panel {
  display: flex;
  flex-direction: column;
  gap: 24px;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding-top: 12px;
}

.shared-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding-bottom: 20px;
  border-bottom: 1px solid var(--border);
}

.shared-section:last-child {
  padding-bottom: 0;
  border-bottom: 0;
}

.shared-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
}

.shared-header-text {
  flex: 1 1 220px;
  min-width: 0;
}

.shared-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.shared-title-row h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--strong);
}

.shared-subtitle {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--muted);
}

.shared-count {
  font-size: 12px;
  color: var(--muted);
  opacity: 0.8;
}

.shared-badge {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--hover);
  font-size: 11px;
  font-weight: 400;
  color: var(--muted);
}

.shared-empty {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--muted);
}

.shared-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.shared-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
}

.shared-row-main {
  min-width: 0;
  flex: 1 1 auto;
}

.shared-row-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 500;
  color: var(--strong);
}

.shared-row-meta {
  margin-top: 2px;
  font-size: 11px;
  color: var(--muted);
}

.shared-row-actions {
  flex-shrink: 0;
}
</style>
