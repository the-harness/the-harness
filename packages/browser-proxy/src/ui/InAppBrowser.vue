<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Toolbar, InputBox. Adaptation: browser navigation, page feedback and tab control. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { ActionMenu, Button, IconButton, MenuAction } from "@harness/ui-components-base";
import { useOptionalService } from "@harness/ui-di";
import { UiSettingsService } from "@harness/ui-settings";
import { UiTabsService } from "@harness/ui-tabs";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { normalizeBrowserAddress } from "../contract.ts";
import { BrowserTabDescriptor, openBrowserTab } from "./BrowserTab.ts";
import { UiBrowserService, useBrowserSession, type BrowserSessionController } from "./session.ts";
import { BrowserTabBannerSlot, BrowserTabToolbarSlot } from "./slots.ts";

const props = defineProps<{
  readonly initialUrl?: string;
  readonly sessionId?: string;
  readonly standalone?: boolean;
  readonly session?: BrowserSessionController;
  readonly hostedIframe?: boolean;
}>();

const bookmarks = [
  { name: "MDN Web Docs", host: "developer.mozilla.org", icon: "i-codicon-book" },
  { name: "GitHub", host: "github.com", icon: "i-codicon-github" },
  { name: "Wikipedia", host: "en.wikipedia.org", icon: "i-codicon-library" },
  { name: "Excalidraw", host: "excalidraw.com", icon: "i-codicon-edit" },
  { name: "Bilibili", host: "www.bilibili.com", icon: "i-codicon-device-camera-video" },
];

const tabs = useOptionalService(UiTabsService);
const settings = useOptionalService(UiSettingsService);
const browser = useOptionalService(UiBrowserService);
const session: BrowserSessionController =
  props.session ??
  useBrowserSession({
    id: props.sessionId,
    onOpenUrl: (initialUrl) => (tabs ? openBrowserTab(tabs, { initialUrl }) : navigate(initialUrl)),
  });
const { url, loading, canGoBack, canGoForward, navigationNotice, agentGrant, agentActivity } =
  session;
const address = ref<HTMLInputElement>();
const draft = ref(url.value || props.initialUrl || "");
const editing = ref(false);
const error = ref("");
const addressText = computed({
  get: () => (props.hostedIframe && !editing.value ? url.value : draft.value),
  set: (value: string) => {
    draft.value = value;
    error.value = "";
  },
});
const copied = ref(false);
const dismissed = ref(false);
const iframe = ref<HTMLIFrameElement | null>(null);
const viewport = ref<HTMLElement | null>(null);
const dialog = computed(() => session.dialogs.value[0]);
let copyTimer: ReturnType<typeof setTimeout> | undefined;

watch([dialog, () => navigationNotice.value], () => {
  dismissed.value = false;
});
watch(
  () => url.value,
  (value, previous) => {
    if (!editing.value || draft.value === previous) draft.value = value;
    copied.value = false;
    error.value = "";
  },
);

const isSearch = computed(() => {
  const value = draft.value.trim();
  if (!value || /^[a-z][a-z\d+.-]*:/i.test(value)) return false;
  const host = value.match(/^([^\s/?#]+)[/?#]/)?.[1];
  if (host && (/[.:@]/.test(host) || host.toLowerCase() === "localhost")) return false;
  return /\s/.test(value) || (!/[./:@]/.test(value) && value !== "localhost");
});

async function editAddress() {
  editing.value = true;
  await nextTick();
  if (editing.value) address.value?.select();
}

function leaveAddress() {
  if (!editing.value) return;
  editing.value = false;
  if (!props.hostedIframe || !draft.value.trim() || error.value) draft.value = url.value;
  if (address.value) address.value.scrollLeft = 0;
}

function cancelAddress(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  error.value = "";
  draft.value = url.value;
  address.value?.blur();
}

async function run(operation: () => Promise<void>) {
  error.value = "";
  try {
    await operation();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

function navigate(target: string) {
  editing.value = false;
  draft.value = target;
  address.value?.blur();
  void run(() => session.navigate(target));
}

function submit(event?: KeyboardEvent) {
  if (event?.isComposing || event?.keyCode === 229) return;
  const value = draft.value.trim();
  if (!value) return;
  if (isSearch.value) {
    navigate(`https://duckduckgo.com/?q=${encodeURIComponent(value)}`);
    return;
  }
  try {
    navigate(normalizeBrowserAddress(value));
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
    address.value?.select();
  }
}

async function copyAddress() {
  try {
    await navigator.clipboard.writeText(url.value);
    copied.value = true;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copied.value = false;
    }, 1600);
  } catch {
    error.value = "Could not copy. Select the address and copy it manually.";
    draft.value = url.value;
    address.value?.focus();
    address.value?.select();
  }
}

function popOut() {
  const target = new URL(window.location.href);
  target.searchParams.set("mode", "browser");
  target.searchParams.set("sessionId", session.id);
  if (url.value) target.searchParams.set("url", url.value);
  else target.searchParams.delete("url");
  if (!window.open(target.href, "_blank")) {
    error.value = "Pop-up blocked. Allow pop-ups to move this tab.";
    return;
  }
  session.takeOverControl();
  for (const [id, tab] of tabs?.tabs ?? []) {
    if (tab.descriptor instanceof BrowserTabDescriptor && tab.descriptor.sessionId === session.id) {
      tabs?.close(id);
      break;
    }
  }
}

const menu = computed(() => [
  {
    id: "browser",
    items: [
      ...(tabs && !props.standalone
        ? [
            {
              item: new MenuAction({
                id: "new",
                label: "New Browser Tab",
                icon: "i-codicon-add",
                run: () => {
                  openBrowserTab(tabs);
                },
              }),
            },
          ]
        : []),
      {
        item: new MenuAction({
          id: "external",
          label: "Open in External Browser",
          icon: "i-codicon-link-external",
          disabled: !url.value,
          run: () => {
            if (/^https?:\/\//i.test(url.value))
              window.open(url.value, "_blank", "noopener,noreferrer");
          },
        }),
      },
      ...(!props.standalone
        ? [
            {
              item: new MenuAction({
                id: "pop",
                label: "Pop Out to Standalone Tab",
                icon: "i-codicon-open-preview",
                run: popOut,
                disabled: agentGrant.value === null,
              }),
            },
          ]
        : []),
      ...(settings
        ? [
            {
              item: new MenuAction({
                id: "settings",
                label: "Browser Settings",
                icon: "i-codicon-settings-gear",
                run: () => {
                  settings.open("browser");
                },
              }),
            },
          ]
        : []),
    ],
  },
]);

onMounted(() => {
  if (props.hostedIframe && browser) browser.setViewport(session.id, viewport.value);
  else session.attachIframe(iframe.value);
  if (url.value && !props.hostedIframe) navigate(url.value);
  else if (!url.value && props.initialUrl) navigate(props.initialUrl);
  else if (!url.value && agentGrant.value === undefined && !session.id.startsWith("chat-")) {
    requestAnimationFrame(() => {
      if (address.value?.checkVisibility() && !url.value && agentGrant.value === undefined) {
        address.value.focus({ preventScroll: true });
      }
    });
  }
});

onBeforeUnmount(() => {
  clearTimeout(copyTimer);
  if (props.hostedIframe && browser) browser.setViewport(session.id, null);
  else session.attachIframe(null);
});

defineExpose({ session });
</script>

<template>
  <div class="harness-in-app-browser">
    <div class="harness-browser-toolbar" role="group" aria-label="Browser navigation">
      <IconButton
        label="Back"
        icon="i-codicon-arrow-left"
        :disabled="!canGoBack"
        @click="run(session.goBack)"
      />
      <IconButton
        label="Forward"
        icon="i-codicon-arrow-right"
        :disabled="!canGoForward"
        @click="run(session.goForward)"
      />
      <IconButton
        :label="loading ? 'Stop' : 'Reload'"
        :icon="loading ? 'i-codicon-close' : 'i-codicon-refresh'"
        :disabled="!url && !loading"
        @click="loading ? session.stop() : session.reload()"
      />
      <div class="harness-browser-url-wrap">
        <span
          v-if="!editing && url"
          class="scheme"
          :class="url.startsWith('https:') ? 'i-codicon-lock' : 'i-codicon-unlock insecure'"
          :title="url.startsWith('https:') ? 'HTTPS via Harness proxy' : 'HTTP · Not encrypted'"
        />
        <span v-else class="i-codicon-search scheme" aria-hidden="true" />
        <input
          ref="address"
          v-model="addressText"
          class="harness-browser-url"
          aria-label="Search DuckDuckGo or enter a URL"
          placeholder="Search or enter URL"
          autocomplete="off"
          autocapitalize="off"
          autocorrect="off"
          :enterkeyhint="isSearch ? 'search' : 'go'"
          spellcheck="false"
          :title="editing && isSearch ? 'Search DuckDuckGo' : url"
          @focus="editAddress"
          @blur="leaveAddress"
          @keydown.enter="submit"
          @keydown.esc.stop="cancelAddress"
        />
        <IconButton
          v-if="editing && draft.trim()"
          :label="isSearch ? 'Search DuckDuckGo' : 'Go to address'"
          icon="i-codicon-arrow-right"
          tabindex="-1"
          @pointerdown.prevent
          @click="submit()"
        />
        <IconButton
          v-else-if="url && !editing"
          :label="copied ? 'Copied' : 'Copy page URL'"
          :icon="copied ? 'i-codicon-check' : 'i-codicon-copy'"
          @click="copyAddress"
        />
      </div>
      <BrowserTabToolbarSlot :session="session" />
      <slot name="toolbar-extra" :session="session" />
      <ActionMenu :groups="menu" label="More browser actions" class="icon-button">
        <span class="i-codicon-ellipsis" aria-hidden="true" />
      </ActionMenu>
      <div
        v-if="loading"
        class="harness-browser-loading-bar"
        role="progressbar"
        aria-label="Loading page"
      />
    </div>

    <div v-if="error || (!dismissed && (navigationNotice || dialog))" class="message" role="status">
      <span
        :class="error || navigationNotice ? 'i-codicon-warning' : 'i-codicon-comment'"
        aria-hidden="true"
      />
      <span class="message-text">{{
        error || navigationNotice || (dialog && `Page ${dialog.type} · ${dialog.message}`)
      }}</span>
      <Button v-if="navigationNotice && !error" @click="session.reload()">Retry</Button>
      <IconButton
        label="Dismiss"
        icon="i-codicon-close"
        @click="
          error = '';
          dismissed = true;
        "
      />
    </div>

    <BrowserTabBannerSlot :session="session" />
    <slot name="banner" :session="session" />
    <div class="harness-browser-viewport">
      <div v-if="!url" class="harness-browser-new-tab">
        <div v-if="agentGrant !== undefined" class="opening" role="status">
          <span class="i-codicon-globe" aria-hidden="true" />
          {{ agentGrant ? "Opening browser…" : "You have control" }}
        </div>
        <div v-else class="start">
          <h2><span class="i-codicon-globe" aria-hidden="true" />In-App Browser</h2>
          <p>Use the address bar to open a site or search DuckDuckGo.</p>
          <div class="shortcuts">
            <button
              v-for="site in bookmarks"
              :key="site.host"
              type="button"
              @click="navigate('https://' + site.host)"
            >
              <span :class="site.icon" aria-hidden="true" />
              <span>{{ site.name }}</span>
              <span class="host">{{ site.host }}</span>
              <span class="i-codicon-arrow-right" aria-hidden="true" />
            </button>
          </div>
          <p class="privacy">
            <span class="i-codicon-shield" aria-hidden="true" />Agents use separate tabs.
          </p>
          <slot name="new-tab-extra" :session="session" />
        </div>
      </div>
      <div
        v-if="hostedIframe && browser"
        ref="viewport"
        class="harness-browser-iframe"
        :class="{ hidden: !url }"
      />
      <iframe
        v-else
        ref="iframe"
        class="harness-browser-iframe"
        :class="{ hidden: !url }"
        title="Browser page"
        referrerpolicy="origin"
        sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-pointer-lock"
        allow="clipboard-write; fullscreen; cross-origin-isolated"
      />
    </div>
    <div
      v-if="agentGrant !== undefined"
      class="harness-browser-agent-banner"
      :class="{ active: agentActivity }"
    >
      <span :class="agentGrant ? 'i-codicon-sparkle' : 'i-codicon-person'" aria-hidden="true" />
      <span class="control" role="status" :title="agentActivity?.detail || agentActivity?.label">
        {{ agentGrant ? "Agent" : "You"
        }}<span class="control-detail">{{
          !agentGrant
            ? " have control"
            : agentActivity
              ? ` · ${agentActivity.label}`
              : " has access"
        }}</span>
      </span>
      <Button
        :variant="agentGrant ? 'secondary' : 'primary'"
        @click="agentGrant ? session.takeOverControl() : session.allowAgentControl()"
      >
        {{ agentGrant ? "Take Over" : "Allow Agent" }}
      </Button>
    </div>
  </div>
</template>

<style scoped>
.harness-in-app-browser {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  color: var(--h-fg);
  background: var(--h-bg);
  font-size: 12px;
  container-type: inline-size;
}
.harness-browser-toolbar,
.harness-browser-agent-banner,
.message {
  display: flex;
  flex: none;
  align-items: center;
  background: var(--h-surface);
  padding: 5px 7px;
  gap: 2px;
}
.harness-browser-toolbar {
  position: relative;
  border-bottom: 1px solid var(--h-border);
}
.harness-browser-toolbar :deep(button) {
  width: 24px;
  height: 24px;
  padding: 0;
  flex: none;
  font-size: 15px;
}
.harness-browser-toolbar :deep(button:disabled) {
  opacity: 0.4;
}
.harness-browser-url-wrap {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  height: 26px;
  margin: 0 4px;
  padding: 0 1px 0 7px;
  gap: 5px;
  background: var(--h-input);
  border: 1px solid var(--h-control-border);
  border-radius: 5px;
}
.harness-browser-url-wrap:focus-within {
  border-color: var(--h-selection-border);
}
.scheme {
  font-size: 13px;
  color: var(--h-muted);
  flex: none;
}
.insecure,
.i-codicon-warning {
  color: var(--h-warning, #d59936);
}
.harness-browser-url {
  flex: 1;
  width: 0;
  min-width: 0;
  height: 100%;
  padding: 0;
  text-overflow: ellipsis;
  font: inherit;
  color: var(--h-fg);
  background: transparent;
  border: 0;
  outline: none;
}
.harness-browser-url-wrap :deep(button) {
  color: var(--h-muted);
  font-size: 13px;
  height: 22px;
  width: 22px;
}
.harness-browser-loading-bar {
  position: absolute;
  bottom: -1px;
  left: 0;
  right: 0;
  height: 2px;
  background: linear-gradient(90deg, transparent, var(--h-accent), transparent) 50% 0 / 180% 100%;
}
@media (prefers-reduced-motion: no-preference) {
  .harness-browser-loading-bar {
    animation: progress 1.25s infinite linear;
  }
}
@keyframes progress {
  from {
    background-position: 200% 0;
  }
  to {
    background-position: -100% 0;
  }
}
.message {
  gap: 7px;
  padding: 5px 9px;
  border-bottom: 1px solid var(--h-border);
}
.message > :not(.message-text) {
  flex: none;
}
.message-text {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  max-height: 5em;
  overflow: auto;
}
.harness-browser-viewport {
  flex: 1;
  display: flex;
  min-width: 0;
  min-height: 0;
}
.harness-browser-iframe {
  flex: 1;
  width: 100%;
  min-width: 0;
  border: none;
  background: var(--h-bg);
}
.hidden {
  display: none;
}
.harness-browser-new-tab {
  flex: 1;
  display: flex;
  overflow: auto;
  padding: 24px clamp(14px, 7cqw, 42px);
}
.start {
  margin: auto;
  min-width: 0;
  width: min(100%, 390px);
}
.start h2,
.privacy,
.opening {
  display: flex;
  align-items: center;
  gap: 8px;
}
.start h2 {
  font-size: 18px;
  line-height: 24px;
  font-weight: 550;
  margin: 0;
  color: var(--h-strong);
}
.i-codicon-globe {
  color: var(--h-accent);
  font-size: 20px;
}
.opening {
  margin: auto;
}
.start p {
  color: var(--h-muted);
  line-height: 1.5;
  margin: 7px 0 0;
}
.shortcuts {
  margin: 18px -7px;
}
.shortcuts button {
  display: flex;
  align-items: center;
  gap: 9px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--h-fg);
  font: inherit;
  padding: 9px 7px;
  width: 100%;
  cursor: pointer;
  white-space: nowrap;
}
.shortcuts button:hover,
.shortcuts button:focus-visible {
  background: var(--h-hover);
  color: var(--h-strong);
}
.shortcuts button:focus-visible {
  outline: 1px solid var(--h-selection-border);
}
.shortcuts button span:first-child {
  font-size: 15px;
  color: var(--h-muted);
  flex: none;
}
.host {
  margin-left: auto;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--h-muted);
  font-size: 11px;
}
.shortcuts .i-codicon-arrow-right {
  opacity: 0;
  flex: none;
}
.shortcuts button:is(:hover, :focus-visible) .i-codicon-arrow-right {
  opacity: 1;
}
.privacy {
  padding-top: 14px;
  border-top: 1px solid var(--h-border);
  font-size: 11px;
  gap: 6px;
}
.harness-browser-agent-banner {
  gap: 7px;
  border-top: 1px solid var(--h-border);
  padding: 5px 9px;
}
.harness-browser-agent-banner > span:first-child {
  flex: none;
  font-size: 15px;
}
.harness-browser-agent-banner.active,
.harness-browser-agent-banner .i-codicon-sparkle {
  color: var(--h-accent);
}
.control {
  flex: 1;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.harness-browser-agent-banner :deep(button),
.message :deep(button) {
  flex: none;
  font-size: 12px;
  white-space: nowrap;
}
@container (max-width: 340px) {
  .harness-browser-toolbar {
    padding-inline: 3px;
    gap: 0;
  }
  .harness-browser-url-wrap {
    margin-inline: 2px;
    padding-left: 5px;
  }
  .scheme {
    display: none;
  }
}
@container (max-width: 270px) {
  .control-detail {
    display: none;
  }
  .harness-browser-url-wrap {
    flex-basis: 100%;
    order: 1;
  }
  .harness-browser-toolbar {
    flex-wrap: wrap;
    row-gap: 4px;
  }
  .harness-browser-toolbar > :deep(button:last-of-type) {
    margin-left: auto;
  }
  .host {
    display: none;
  }
  .shortcuts .i-codicon-arrow-right {
    margin-left: auto;
  }
}
</style>
