<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: StatusBarEntry, QuickInputShell, QuickPick. Adaptation: Harness connection information above context-sensitive actions. -->
<script setup lang="ts">
import { computed, onScopeDispose, ref, watchEffect } from "vue";
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
  TooltipContent,
  TooltipPortal,
  TooltipRoot,
  TooltipTrigger,
} from "reka-ui";
import { GatewayStateSyncContract } from "../contract.ts";
import { UiGatewayService } from "../ui/index.ts";
import { StateSyncClientService } from "@harness/state-sync";
import { WebTransportConnection } from "@harness/transport-web/client";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";

const connection = useService(WebTransportConnection);
const notifications = useService(UiNotificationService);
const gateway = useService(UiGatewayService);
const status = connection.status;
const retryAttempt = connection.retryAttempt;
const nextRetryAt = connection.nextRetryAt;
const lastError = connection.lastError;
const isOffline = connection.isOffline;
const { catalog } = useService(StateSyncClientService).use(GatewayStateSyncContract);
const harness = computed(() => {
  const snapshot = catalog.value;
  const harnessId = connection.getHarnessId() ?? snapshot?.defaultHarnessId;
  return snapshot?.items.find((item) => item.harnessId === harnessId);
});
const retryAction = ref<HTMLButtonElement>();
const connectingHarnesses = ref(new Set<string>());
let openedByPointer = false;

const now = ref(Date.now());
let countdownTimer: ReturnType<typeof setInterval> | null = null;
watchEffect(() => {
  const target = nextRetryAt.value;
  if (countdownTimer !== null) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
  if (target === undefined) return;
  now.value = Date.now();
  countdownTimer = setInterval(() => {
    now.value = Date.now();
  }, 250);
});
onScopeDispose(() => {
  if (countdownTimer !== null) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
});

const remainingSeconds = computed(() => {
  const target = nextRetryAt.value;
  if (target === undefined) return 0;
  return Math.max(0, Math.ceil((target - now.value) / 1000));
});

const labels = {
  connected: "Connected",
  connecting: "Connecting…",
  reconnecting: "Reconnecting…",
  disconnected: "Disconnected",
};
const icons = {
  connected: "i-codicon-vm",
  connecting: "i-codicon-sync statusbar-icon-spinning",
  reconnecting: "i-codicon-sync statusbar-icon-spinning",
  disconnected: "i-codicon-debug-disconnect",
};
const phaseLabel = computed(() => {
  if (isOffline.value) return "Offline";
  return labels[status.value];
});
const harnessName = computed(() => harness.value?.name ?? "Gateway");
const host = computed(() => harness.value?.location);
const triggerLabel = computed(() => {
  if (status.value === "connected") return harnessName.value;
  if (status.value === "reconnecting" && remainingSeconds.value > 0) {
    return `Reconnecting (${remainingSeconds.value}s)`;
  }
  return phaseLabel.value;
});
const tooltipText = computed(() => {
  if (status.value === "connected") {
    const rtt = connection.roundTripTimeMs;
    return rtt !== undefined ? `${harnessName.value} · ${Math.round(rtt)} ms` : harnessName.value;
  }
  if (status.value === "reconnecting") {
    return [
      "Reconnecting",
      retryAttempt.value > 0 ? `#${retryAttempt.value}` : "",
      remainingSeconds.value > 0 ? `${remainingSeconds.value}s` : "",
      lastError.value ?? "",
    ]
      .filter(Boolean)
      .join(" · ");
  }
  if (status.value === "disconnected") {
    return [phaseLabel.value, lastError.value ?? ""].filter(Boolean).join(" · ");
  }
  return phaseLabel.value;
});
const canRetry = computed(
  () => !isOffline.value && (
    status.value === "disconnected" ||
    (status.value === "reconnecting" && nextRetryAt.value !== undefined)
  ),
);
const retryButtonLabel = computed(() =>
  status.value === "reconnecting" ? "Reconnect now" : "Retry connection",
);

function onTriggerClick(event: MouseEvent) {
  openedByPointer = event.detail > 0;
}

function focusConnectionDialog(event: Event) {
  const target = !openedByPointer && canRetry.value
    ? retryAction.value
    : event.currentTarget;
  if (!(target instanceof HTMLElement)) return;
  event.preventDefault();
  target.focus();
}

async function connectHarness(harnessId: string) {
  const item = gateway.harnesses.value.find((item) => item.harnessId === harnessId);
  if (status.value !== "connected" || isOffline.value || item?.status === "connecting" || connectingHarnesses.value.has(harnessId)) return;
  connectingHarnesses.value.add(harnessId);
  try {
    await gateway.connect(harnessId);
  } catch (error) {
    notifications.error(error instanceof Error ? error.message : "Failed to connect harness");
  } finally {
    connectingHarnesses.value.delete(harnessId);
  }
}

async function retryConnection() {
  if (!canRetry.value) return;
  retryAction.value?.closest<HTMLElement>('[role="dialog"]')?.focus();
  try {
    await connection.reconnectNow();
  } catch {
    notifications.error("Connection failed");
    retryAction.value?.focus();
  }
}
</script>

<template>
  <DialogRoot>
    <span class="sr-only" aria-live="polite" aria-atomic="true">{{ phaseLabel }}</span>
    <TooltipRoot>
      <TooltipTrigger as-child>
        <DialogTrigger as-child>
          <button
            class="statusbar-item connection-status"
            :class="{
              'connection-status-accent': status === 'connected' && harness && harness.kind !== 'local',
              'connection-status-warning': status === 'reconnecting',
              'connection-status-error': status === 'disconnected',
            }"
            type="button"
            aria-label="Harness connection"
            :aria-description="phaseLabel"
            @click="onTriggerClick"
          >
            <span class="statusbar-icon" :class="icons[status]" aria-hidden="true" />
            <span class="connection-label">{{ triggerLabel }}</span>
          </button>
        </DialogTrigger>
      </TooltipTrigger>
      <TooltipPortal>
        <TooltipContent class="connection-tooltip" side="top" :side-offset="6">
          {{ tooltipText }}
        </TooltipContent>
      </TooltipPortal>
    </TooltipRoot>
    <DialogPortal>
      <DialogOverlay class="dialog-overlay" />
      <DialogContent
        class="command-palette connection-dialog"
        @open-auto-focus="focusConnectionDialog"
        @escape-key-down="
          (event) => {
            if (event.isComposing || event.keyCode === 229) event.preventDefault();
          }
        "
      >
        <header class="connection-dialog-header">
          <DialogTitle>Harness connection</DialogTitle>
          <DialogClose as-child>
            <button type="button" class="icon-button" aria-label="Close connection details">
              <span class="i-codicon-close" aria-hidden="true" />
            </button>
          </DialogClose>
        </header>
        <DialogDescription class="sr-only">Current Harness host and gateway connection.</DialogDescription>
        <div class="connection-details-heading">
          <span class="i-codicon-vm" aria-hidden="true" />
          <strong>{{ harnessName }}</strong>
          <span class="connection-details-phase" aria-live="polite" aria-atomic="true">
            <span
              :class="status === 'connected' ? 'i-codicon-check' : icons[status]"
              aria-hidden="true"
            />
            {{ phaseLabel }}
          </span>
        </div>
        <dl class="connection-details-fields">
          <template v-if="host">
            <dt>Host</dt>
            <dd>{{ host }}</dd>
          </template>
          <dt>Endpoint</dt>
          <dd><code>{{ connection.endpoint }}</code></dd>
          <template v-if="status === 'connected' && connection.roundTripTimeMs !== undefined">
            <dt>Latency</dt>
            <dd>{{ Math.round(connection.roundTripTimeMs) }} ms</dd>
          </template>
          <template v-if="status === 'reconnecting' && retryAttempt > 0">
            <dt>Retry</dt>
            <dd>
              Attempt {{ retryAttempt }}<template v-if="remainingSeconds > 0"> · {{ remainingSeconds }}s</template>
            </dd>
          </template>
          <template v-if="status !== 'connected' && lastError">
            <dt>Reason</dt>
            <dd>{{ lastError }}</dd>
          </template>
        </dl>
        <div v-if="gateway.harnesses.value.length > 0" class="connection-harnesses">
          <div class="connection-harnesses-title">Harnesses</div>
          <div
            v-for="item in gateway.harnesses.value"
            :key="item.harnessId"
            class="connection-harness-row"
          >
            <span class="connection-harness-name">
              {{ item.name }}
              <span v-if="item.location" class="connection-harness-location">({{ item.location }})</span>
              <span v-if="item.error" class="connection-harness-error">{{ item.error }}</span>
            </span>
            <span class="connection-harness-status">{{ item.status ?? "idle" }}</span>
            <button
              v-if="item.status !== 'connected'"
              type="button"
              class="connection-harness-action"
              :aria-label="`${item.status === 'connecting' || connectingHarnesses.has(item.harnessId) ? 'Connecting' : 'Connect'} to ${item.name}`"
              :disabled="item.status === 'connecting' || connectingHarnesses.has(item.harnessId) || status !== 'connected' || isOffline"
              @click="connectHarness(item.harnessId)"
            >
              {{ item.status === "connecting" || connectingHarnesses.has(item.harnessId) ? "Connecting…" : "Connect" }}
            </button>
          </div>
        </div>
        <div v-if="status !== 'connected'" class="command-results connection-actions">
          <button
            ref="retryAction"
            type="button"
            :aria-disabled="!canRetry || undefined"
            @click="retryConnection"
          >
            <span class="i-codicon-refresh" aria-hidden="true" />
            {{ retryButtonLabel }}
          </button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
.connection-status {
  flex: 0 0 auto;
  min-width: 0;
  max-width: min(38vw, 220px);
}

.connection-status .statusbar-icon {
  width: 14px;
  height: 14px;
  font-size: 14px;
}

.connection-status-accent {
  --status-item-background: var(--button);
  --status-item-hover: color-mix(in srgb, var(--button), black 10%);
  --status-item-pressed: color-mix(in srgb, var(--button), black 18%);
  --status-item-foreground: #fff;
}

.connection-status-warning {
  --status-item-background: var(--warning-bg);
  --status-item-hover: color-mix(in srgb, var(--warning-bg), var(--fg) 12%);
  --status-item-pressed: color-mix(in srgb, var(--warning-bg), var(--fg) 20%);
  --status-item-foreground: var(--warning-fg);
}

.connection-status-error {
  --status-item-background: var(--error-bg);
  --status-item-hover: color-mix(in srgb, var(--error-bg), var(--fg) 12%);
  --status-item-pressed: color-mix(in srgb, var(--error-bg), var(--fg) 20%);
  --status-item-foreground: var(--error-fg);
}

.connection-status-accent:focus-visible,
.connection-status-warning:focus-visible,
.connection-status-error:focus-visible {
  outline-color: currentColor;
}

:global(.connection-tooltip) {
  z-index: 2600;
  max-width: min(360px, calc(100vw - 24px));
  padding: 6px 8px;
  background: var(--raised);
  color: var(--fg);
  border: 1px solid var(--border);
  border-radius: 4px;
  box-shadow: 0 4px 12px var(--shadow);
  font-size: 12px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}

.connection-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:global(.command-palette.connection-dialog) {
  top: 42px;
  max-height: calc(100dvh - 58px);
  overflow: auto;
}

:global(.connection-dialog:focus) {
  outline: none;
}

.connection-dialog-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 2px 4px 7px;
  color: var(--muted);
}

.connection-dialog-header h2 {
  margin: 0;
  font-size: 12px;
  font-weight: 500;
}

.connection-dialog-header .icon-button {
  width: 22px;
  height: 22px;
}

.connection-details-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px 3px;
  color: var(--strong);
}

.connection-details-heading > .i-codicon-vm {
  font-size: 16px;
  color: var(--muted);
}

.connection-details-heading strong {
  min-width: 0;
  margin-right: auto;
  overflow-wrap: anywhere;
  font-size: 14px;
  font-weight: 600;
  user-select: text;
  -webkit-user-select: text;
}

.connection-details-phase {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: 8px;
  color: var(--muted);
  font-size: 12px;
  white-space: nowrap;
}

.connection-details-fields {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 2px 12px;
  margin: 0;
  padding: 4px 8px 9px;
  font-size: 12px;
}

.connection-details-fields dt {
  color: var(--muted);
}

.connection-details-fields dd {
  margin: 0;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}

.connection-details-fields code {
  font: 12px "SFMono-Regular", Consolas, "Liberation Mono", monospace;
}

.connection-actions {
  border-top: 1px solid var(--border);
  padding-top: 4px;
}

.connection-actions button {
  min-height: 26px;
  height: auto;
}

.command-results.connection-actions button:focus-visible {
  background: var(--menu-selection);
  color: var(--strong);
}

.connection-actions button[aria-disabled="true"] {
  opacity: 0.55;
  cursor: default;
}

.connection-harnesses {
  border-top: 1px solid var(--border);
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.connection-harnesses-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--muted);
  text-transform: uppercase;
}

.connection-harness-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.connection-harness-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.connection-harness-location,
.connection-harness-status {
  color: var(--muted);
  font-size: 11px;
}

.connection-harness-error {
  display: block;
  color: var(--error-fg);
  overflow-wrap: anywhere;
  white-space: normal;
  user-select: text;
  -webkit-user-select: text;
}

.connection-harness-action {
  border: 1px solid var(--border);
  background: transparent;
  color: var(--fg);
  border-radius: 3px;
  padding: 1px 6px;
  font-size: 11px;
  cursor: pointer;
}

.connection-harness-action:disabled {
  opacity: 0.55;
  cursor: default;
}

.connection-harness-action:hover:not(:disabled) {
  background: var(--menu-selection);
}
</style>
