<script setup lang="ts">
import {
  AccessGrant,
  ExpiresAtAccessConstraint,
} from "@harness/access";
import { HarnessAccessResource } from "@harness/gateway/access";
import { UiGatewayService } from "@harness/gateway/ui";
import {
  SessionAccessResource,
  SessionPromptCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { Button, IconButton, SelectBox, type SelectOption } from "@harness/ui-components-base";
import { useOptionalService } from "@harness/ui-di";
import { UiSettingsService } from "@harness/ui-settings";
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from "reka-ui";
import { computed, ref, watch } from "vue";
import type { ShareRecord } from "../types.ts";
import { UiShareService } from "../ui.ts";

const shareService = useOptionalService(UiShareService);
const gateway = useOptionalService(UiGatewayService);
const settings = useOptionalService(UiSettingsService);

const accessMode = ref<"read" | "prompt">("read");
const expiry = ref<"never" | "1h" | "24h" | "7d">("24h");
const selectedTransportId = ref<string>("");
const busy = ref(false);
const revoking = ref(false);
const errorMessage = ref("");
const activeShare = ref<ShareRecord | undefined>(undefined);
const activeSecret = ref<string | undefined>(undefined);
let generation = 0;

const EXPIRY_MS: Record<typeof expiry.value, number | undefined> = {
  never: undefined,
  "1h": 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
};

const accessOptions: readonly SelectOption[] = [
  { label: "Read-only", value: "read" },
  { label: "Can send messages", value: "prompt" },
];

const expiryOptions: readonly SelectOption[] = [
  { label: "In 1 hour", value: "1h" },
  { label: "In 24 hours", value: "24h" },
  { label: "In 7 days", value: "7d" },
  { label: "Never", value: "never" },
];

const open = computed({
  get: () => shareService?.dialogTarget.value !== undefined,
  set: (value: boolean) => {
    if (!value) shareService?.closeDialog();
  },
});

const target = computed(() => shareService?.dialogTarget.value);
const transports = computed(() => shareService?.transports.value ?? []);
const transportOptions = computed<SelectOption[]>(() =>
  transports.value.map((transport) => ({ label: transport.label, value: transport.id })),
);
const activeTransport = computed(
  () =>
    transports.value.find((transport) => transport.id === selectedTransportId.value) ??
    transports.value[0],
);

watch(
  transports,
  (list) => {
    if (!list.some((transport) => transport.id === selectedTransportId.value)) {
      selectedTransportId.value = list[0]?.id ?? "";
    }
  },
  { immediate: true },
);

function currentSessionGrants() {
  if (!target.value) return undefined;
  const harnessId = gateway?.defaultHarnessId.value;
  const path = harnessId
    ? [
        HarnessAccessResource.create({ harnessId }),
        SessionAccessResource.create({ sessionId: target.value.sessionId }),
      ]
    : [SessionAccessResource.create({ sessionId: target.value.sessionId })];
  const capabilities =
    accessMode.value === "prompt"
      ? [SessionPromptCapability.create()]
      : [SessionReadCapability.create()];
  const expiresInMs = EXPIRY_MS[expiry.value];
  const constraints =
    expiresInMs !== undefined
      ? [ExpiresAtAccessConstraint.create({ expiresAt: Date.now() + expiresInMs })]
      : undefined;
  return [
    AccessGrant.create({
      path,
      capabilities,
      ...(constraints ? { constraints } : {}),
    }),
  ];
}

async function ensureShare(): Promise<void> {
  if (!shareService || !target.value) return;
  const grants = currentSessionGrants();
  if (!grants) return;
  const gen = ++generation;
  busy.value = true;
  errorMessage.value = "";
  try {
    const label = target.value.label?.trim();
    const created = await shareService.create({
      ...(label ? { label } : {}),
      grants,
    });
    if (gen !== generation) return;
    activeShare.value = created.share;
    activeSecret.value = created.secret;
  } catch (error) {
    if (gen !== generation) return;
    errorMessage.value = error instanceof Error ? error.message : "Could not create share link.";
  } finally {
    if (gen === generation) busy.value = false;
  }
}

watch(target, (next) => {
  generation += 1;
  accessMode.value = "read";
  expiry.value = "24h";
  activeShare.value = undefined;
  activeSecret.value = undefined;
  errorMessage.value = "";
  busy.value = false;
  if (next) {
    void ensureShare();
  }
});

watch([accessMode, expiry], async () => {
  if (!shareService || !target.value || !activeShare.value) return;
  const grants = currentSessionGrants();
  if (!grants) return;
  const gen = generation;
  const shareId = activeShare.value.id;
  errorMessage.value = "";
  try {
    const updated = await shareService.update({
      id: shareId,
      grants,
    });
    if (gen === generation && updated) activeShare.value = updated;
  } catch (error) {
    if (gen === generation) {
      errorMessage.value = error instanceof Error ? error.message : "Could not update share settings.";
    }
  }
});

function manageLinks(): void {
  shareService?.closeDialog();
  settings?.open("shared-links");
}
</script>

<template>
  <DialogRoot v-if="shareService" v-model:open="open">
    <DialogPortal>
      <DialogOverlay class="dialog-overlay share-backdrop" />
      <DialogContent
        class="share-dialog"
        aria-modal="true"
        @escape-key-down="($event.isComposing || $event.keyCode === 229) && $event.preventDefault()"
      >
        <header class="share-dialog-titlebar">
          <DialogTitle class="share-dialog-title">
            {{ target?.label ? `Share “${target.label}”` : "Share Conversation" }}
          </DialogTitle>
          <DialogClose as-child>
            <IconButton icon="i-codicon-close" label="Close Share Dialog" size="sm" />
          </DialogClose>
        </header>

        <div class="share-dialog-body">
          <DialogDescription class="sr-only">
            Configure link permissions and copy the share link.
          </DialogDescription>

          <div class="share-controls">
            <label class="share-field">
              <span class="share-field-label">Access</span>
              <SelectBox
                v-model="accessMode"
                :options="accessOptions"
                aria-label="Access"
                class="share-control-select"
              />
            </label>

            <label class="share-field">
              <span class="share-field-label">Expires</span>
              <SelectBox
                v-model="expiry"
                :options="expiryOptions"
                aria-label="Expires"
                class="share-control-select"
              />
            </label>
          </div>

          <div v-if="transports.length > 1" class="share-transport-row">
            <span class="share-transport-label">Via</span>
            <SelectBox
              v-model="selectedTransportId"
              :options="transportOptions"
              aria-label="Share via"
              class="share-transport-select"
            />
          </div>

          <p v-if="busy && !activeShare" class="share-status">Creating share link…</p>
          <component
            :is="activeTransport.component"
            v-else-if="activeTransport && activeShare && activeSecret"
            :share="activeShare"
            :secret="activeSecret"
          />
          <p v-else-if="activeShare && !activeTransport" class="share-status">
            No share transport available.
          </p>

          <p v-if="errorMessage" class="share-error" role="alert">{{ errorMessage }}</p>

          <footer class="share-footer">
            <button type="button" class="share-manage-link" @click="manageLinks">
              <span class="i-codicon-settings-gear" aria-hidden="true" />
              <span>Manage links</span>
            </button>
            <DialogClose as-child>
              <Button variant="secondary">Done</Button>
            </DialogClose>
          </footer>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.share-backdrop {
  background: var(--shadow);
}

.share-dialog {
  position: fixed;
  top: 50%;
  left: 50%;
  z-index: 1502;
  display: flex;
  flex-direction: column;
  width: min(440px, calc(100vw - 24px));
  box-sizing: border-box;
  transform: translate(-50%, -50%);
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--raised);
  box-shadow: 0 12px 36px var(--shadow);
}

.share-dialog-titlebar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 36px;
  padding: 4px 8px 4px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}

.share-dialog-title {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--strong);
  font-size: 13px;
  font-weight: 600;
}

.share-dialog-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
}

.share-controls {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  font-size: 12px;
  line-height: 16px;
}

.share-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.share-field-label {
  color: var(--muted);
  font-size: 11px;
  font-weight: 500;
}

.share-control-select {
  width: 100%;
  height: 26px;
  min-height: 26px;
  box-sizing: border-box;
  font-size: 12px;
  line-height: 16px;
}

.share-transport-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
  color: var(--muted);
}

.share-transport-select {
  min-width: 160px;
}

.share-status {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
}

.share-error {
  margin: 0;
  color: var(--danger, #f48771);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.share-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 4px;
}

.share-manage-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
  cursor: pointer;
}

.share-manage-link:hover {
  color: var(--fg);
  text-decoration: underline;
}
</style>
