<script setup lang="ts">
import { nextTick, reactive, ref } from "vue";
import { UiGatewayService } from "@harness/gateway/ui";
import { Button } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSettingsService } from "@harness/ui-settings";

const gateway = useService(UiGatewayService);
const settings = useService(UiSettingsService);
const notifications = useService(UiNotificationService);
const panel = ref<HTMLElement>();
const pending = reactive(new Map<string, "connecting" | "removing">());

async function runHarnessAction(
  harnessId: string,
  action: "connecting" | "removing",
  event: MouseEvent,
) {
  const item = gateway.harnesses.value.find((item) => item.harnessId === harnessId);
  if (!item || item.status === "connecting" || pending.has(harnessId)) return;
  const trigger = event.currentTarget as HTMLButtonElement;
  const restoreFocus = document.activeElement === trigger;
  const index = gateway.harnesses.value.indexOf(item);
  const row = trigger.closest("li");
  pending.set(harnessId, action);
  try {
    if (action === "connecting") await gateway.connect(harnessId);
    else await gateway.remove(harnessId, item.kind);
  } catch (error) {
    const fallback = action === "connecting" ? "Failed to connect harness" : "Failed to remove harness";
    notifications.error(error instanceof Error ? error.message : fallback);
  } finally {
    pending.delete(harnessId);
    await nextTick();
    if (restoreFocus && (document.activeElement === trigger || document.activeElement === document.body)) {
      const rows = panel.value?.querySelectorAll<HTMLElement>(".harnesses-row");
      const nextRow = row?.isConnected ? row : rows?.[Math.min(index, rows.length - 1)];
      const target = trigger.isConnected && !trigger.disabled
        ? trigger
        : nextRow?.querySelector<HTMLButtonElement>("button:not(:disabled)");
      (target ?? panel.value)?.focus();
    }
  }
}

function configureHarness(harnessId: string) {
  settings.open("providers", harnessId);
}
</script>

<template>
  <section ref="panel" class="harnesses-panel" tabindex="-1">
    <header class="harnesses-heading">
      <h3>Harnesses</h3>
    </header>
    <ul class="harnesses-list">
      <li
        v-for="item in gateway.harnesses.value"
        :key="item.harnessId"
        class="harnesses-row"
        :aria-busy="pending.has(item.harnessId) || item.status === 'connecting'"
      >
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
              :class="{ 'harnesses-pill-ok': item.status === 'connected' && !pending.has(item.harnessId), 'harnesses-pill-err': item.status === 'error' && !pending.has(item.harnessId) }"
            >
              {{ pending.get(item.harnessId) ?? item.status ?? "idle" }}
            </span>
          </div>
          <span v-if="item.location" class="harnesses-muted">{{ item.location }}</span>
          <span v-if="item.error" class="harnesses-error">{{ item.error }}</span>
        </div>
        <div class="harnesses-row-actions">
          <Button
            v-if="item.status !== 'connected'"
            :disabled="item.status === 'connecting' || pending.has(item.harnessId)"
            @click="runHarnessAction(item.harnessId, 'connecting', $event)"
          >
            {{ item.status === "connecting" || pending.get(item.harnessId) === "connecting" ? "Connecting…" : "Connect" }}
          </Button>
          <Button
            v-else
            :disabled="pending.has(item.harnessId)"
            @click="configureHarness(item.harnessId)"
          >
            Configure…
          </Button>
          <Button
            v-if="gateway.canRemove(item.kind)"
            :disabled="item.status === 'connecting' || pending.has(item.harnessId)"
            @click="runHarnessAction(item.harnessId, 'removing', $event)"
          >
            {{ pending.get(item.harnessId) === "removing" ? "Removing…" : "Remove" }}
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
  overflow-wrap: anywhere;
}

.harnesses-row-title {
  display: flex;
  flex-wrap: wrap;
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
