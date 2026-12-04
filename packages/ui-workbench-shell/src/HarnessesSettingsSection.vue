<script setup lang="ts">
import { UiGatewayService } from "@harness/gateway/ui";
import { Button } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSettingsService } from "@harness/ui-settings";

const gateway = useService(UiGatewayService);
const settings = useService(UiSettingsService);
const notifications = useService(UiNotificationService);

async function connectHarness(harnessId: string) {
  try {
    await gateway.connect(harnessId);
  } catch (error) {
    notifications.error(error instanceof Error ? error.message : "Failed to connect harness");
  }
}

function configureHarness(harnessId: string) {
  settings.open("providers", harnessId);
}

async function removeHarness(harnessId: string, kind: string) {
  try {
    await gateway.remove(harnessId, kind);
  } catch (error) {
    notifications.error(error instanceof Error ? error.message : "Failed to remove harness");
  }
}
</script>

<template>
  <section class="harnesses-panel">
    <header class="harnesses-heading">
      <h3>Harnesses</h3>
    </header>
    <ul class="harnesses-list">
      <li v-for="item in gateway.harnesses.value" :key="item.harnessId" class="harnesses-row">
        <span
          class="harnesses-glyph"
          :class="item.kind === 'local' ? 'i-codicon-vm' : 'i-codicon-remote'"
          aria-hidden="true"
        />
        <div class="harnesses-row-main">
          <div class="harnesses-row-title">
            <strong>{{ item.name }}</strong>
            <span class="harnesses-pill">{{ item.kind }}</span>
            <span
              class="harnesses-pill"
              :class="{ 'harnesses-pill-ok': item.status === 'connected', 'harnesses-pill-err': item.status === 'error' }"
            >
              {{ item.status ?? "idle" }}
            </span>
          </div>
          <span v-if="item.location" class="harnesses-muted">{{ item.location }}</span>
          <span v-if="item.error" class="harnesses-error">{{ item.error }}</span>
        </div>
        <div class="harnesses-row-actions">
          <Button
            v-if="item.status !== 'connected'"
            :disabled="item.status === 'connecting'"
            @click="connectHarness(item.harnessId)"
          >
            {{ item.status === "connecting" ? "Connecting…" : "Connect" }}
          </Button>
          <Button
            v-else
            @click="configureHarness(item.harnessId)"
          >
            Configure…
          </Button>
          <Button
            v-if="gateway.canRemove(item.kind)"
            @click="removeHarness(item.harnessId, item.kind)"
          >
            Remove
          </Button>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.harnesses-panel {
  display: flex;
  flex: none;
  flex-direction: column;
  padding: 4px 12px 10px;
  color: var(--fg);
}

.harnesses-heading {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 14px;
}

.harnesses-heading h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.harnesses-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.harnesses-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: color-mix(in srgb, var(--panel), var(--fg) 2%);
}

.harnesses-glyph {
  flex: none;
  width: 16px;
  height: 16px;
  color: var(--muted);
}

.harnesses-row-main {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.harnesses-row-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
}

.harnesses-pill {
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--muted);
}

.harnesses-pill-ok {
  color: var(--fg);
  border-color: color-mix(in srgb, var(--button), transparent 55%);
  background: color-mix(in srgb, var(--button), transparent 86%);
}

.harnesses-pill-err {
  color: var(--error-fg);
  border-color: color-mix(in srgb, var(--error-fg), transparent 55%);
}

.harnesses-muted {
  font-size: 12px;
  color: var(--muted);
}

.harnesses-error {
  font-size: 12px;
  color: var(--error-fg);
}

.harnesses-row-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
}
</style>
