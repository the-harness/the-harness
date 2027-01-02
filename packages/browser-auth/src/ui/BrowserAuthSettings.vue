<script setup lang="ts">
import { UiBrowserService } from "@harness/browser-proxy/ui";
import { RpcClientService } from "@harness/rpc";
import { useOptionalService, useService } from "@harness/ui-di";
import { computed, onMounted, ref, watch } from "vue";
import {
  BrowserAuthRpcContract,
  type ChromeProfileInfo,
  type ChromeSiteSummary,
  type CredentialSummary,
} from "../contract.ts";
import { browserAccountsTab, browserImportContextHost } from "./dialog-state.ts";

const authRpc = useService(RpcClientService).use(BrowserAuthRpcContract);
const uiBrowser = useOptionalService(UiBrowserService);

const profiles = ref<readonly ChromeProfileInfo[]>([]);
const selectedProfileDir = ref("");
const sites = ref<readonly ChromeSiteSummary[]>([]);
const selectedDomains = ref<ReadonlySet<string>>(new Set());
const siteSearch = ref("");
const importCookies = ref(true);
const importPasswords = ref(true);
const loadingProfiles = ref(false);
const loadingSites = ref(false);
const importing = ref(false);
const statusMessage = ref<string | null>(null);
const statusKind = ref<"info" | "ok" | "error">("info");

const credentials = ref<readonly CredentialSummary[]>([]);
const loginSearch = ref("");
const showAddForm = ref(false);
const newOrigin = ref("");
const newUsername = ref("");
const newPassword = ref("");
const savingCred = ref(false);

const activeTabHost = computed<string | null>(() => {
  if (browserImportContextHost.value) return browserImportContextHost.value;
  const activeUrl = uiBrowser?.activeSession.value?.url.value;
  if (!activeUrl) return null;
  try {
    const parsed = new URL(activeUrl);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.hostname;
    }
  } catch {
    return null;
  }
  return null;
});

const matchedCurrentSite = computed<ChromeSiteSummary | null>(() => {
  const host = activeTabHost.value?.toLowerCase();
  if (!host) return null;
  return (
    sites.value.find(
      (s) => host === s.domain || host.endsWith(`.${s.domain}`),
    ) ?? null
  );
});

const filteredSites = computed(() => {
  const q = siteSearch.value.trim().toLowerCase();
  if (!q) return sites.value;
  return sites.value.filter(
    (s) =>
      s.domain.includes(q) ||
      s.usernames.some((u) => u.toLowerCase().includes(q)),
  );
});

const allFilteredSelected = computed(() => {
  if (filteredSites.value.length === 0) return false;
  return filteredSites.value.every((s) => selectedDomains.value.has(s.domain));
});

const selectedCount = computed(() => selectedDomains.value.size);

const filteredCredentials = computed(() => {
  const q = loginSearch.value.trim().toLowerCase();
  if (!q) return credentials.value;
  return credentials.value.filter(
    (c) =>
      c.hostname.toLowerCase().includes(q) ||
      c.username.toLowerCase().includes(q) ||
      c.origin.toLowerCase().includes(q),
  );
});

const selectedProfile = computed<ChromeProfileInfo | null>(
  () => profiles.value.find((p) => p.dir === selectedProfileDir.value) ?? null,
);

const isFirefoxProfile = computed(() => selectedProfile.value?.browser === "firefox");

function formatBrowserName(browser: ChromeProfileInfo["browser"]): string {
  if (browser === "edge") return "Edge";
  if (browser === "firefox") return "Firefox";
  return "Chrome";
}

function formatProfileLabel(profile: ChromeProfileInfo): string {
  const prefix = formatBrowserName(profile.browser);
  if (profile.name && profile.name !== profile.id) {
    return `${prefix} · ${profile.name} (${profile.id})`;
  }
  return `${prefix} · ${profile.name || profile.id}`;
}

function toggleDomain(domain: string): void {
  const next = new Set(selectedDomains.value);
  if (next.has(domain)) {
    next.delete(domain);
  } else {
    next.add(domain);
  }
  selectedDomains.value = next;
}

function toggleSelectAllFiltered(): void {
  const next = new Set(selectedDomains.value);
  if (allFilteredSelected.value) {
    for (const s of filteredSites.value) next.delete(s.domain);
  } else {
    for (const s of filteredSites.value) next.add(s.domain);
  }
  selectedDomains.value = next;
}

function clearSelection(): void {
  selectedDomains.value = new Set();
}

async function loadSites(profileDir: string): Promise<void> {
  if (!profileDir) {
    sites.value = [];
    selectedDomains.value = new Set();
    return;
  }
  loadingSites.value = true;
  try {
    const list = await authRpc.listChromeSites({ profileDir });
    sites.value = list;
    selectedDomains.value = new Set(list.map((s) => s.domain));
  } catch (err) {
    sites.value = [];
    selectedDomains.value = new Set();
    statusKind.value = "error";
    statusMessage.value = err instanceof Error ? err.message : String(err);
  } finally {
    loadingSites.value = false;
  }
}

async function loadProfiles(): Promise<void> {
  loadingProfiles.value = true;
  try {
    const list = await authRpc.listChromeProfiles({});
    profiles.value = list;
    if (!selectedProfileDir.value && list.length > 0) {
      selectedProfileDir.value = list[0]!.dir;
    } else if (selectedProfileDir.value) {
      await loadSites(selectedProfileDir.value);
    }
  } catch (err) {
    statusKind.value = "error";
    statusMessage.value = err instanceof Error ? err.message : String(err);
  } finally {
    loadingProfiles.value = false;
  }
}

async function loadCredentials(): Promise<void> {
  try {
    credentials.value = await authRpc.listCredentials({});
  } catch {
    credentials.value = [];
  }
}

async function runImport(domains?: readonly string[]): Promise<void> {
  if (!selectedProfileDir.value) {
    statusKind.value = "error";
    statusMessage.value = "Select a Chrome profile first.";
    return;
  }
  const wantPasswords = importPasswords.value && !isFirefoxProfile.value;
  if (!importCookies.value && !wantPasswords) {
    statusKind.value = "error";
    statusMessage.value = "Select at least one data type to import.";
    return;
  }
  importing.value = true;
  statusKind.value = "info";
  statusMessage.value = isFirefoxProfile.value
    ? "Importing Firefox cookies..."
    : "Requesting Keychain authorization and importing...";
  try {
    const result = await authRpc.importFromChrome({
      profileDir: selectedProfileDir.value,
      domains: domains && domains.length > 0 ? domains : undefined,
      importCookies: importCookies.value,
      importPasswords: wantPasswords,
    });
    const scopeLabel =
      domains && domains.length === 1
        ? ` for ${domains[0]}`
        : domains && domains.length > 1
          ? ` from ${domains.length} sites`
          : "";
    statusKind.value = "ok";
    statusMessage.value = `Imported ${result.cookiesImported} cookies and ${result.passwordsImported} saved logins${scopeLabel}.`;
    await loadCredentials();
    if (result.cookiesImported > 0) {
      const active = uiBrowser?.activeSession.value;
      if (active?.url.value) {
        active.reload();
      }
    }
  } catch (err) {
    statusKind.value = "error";
    statusMessage.value = `Import failed: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    importing.value = false;
  }
}

async function handleImportSelected(): Promise<void> {
  const list = Array.from(selectedDomains.value);
  if (list.length === 0) return;
  const isAllSelected = sites.value.length > 0 && list.length === sites.value.length;
  await runImport(isAllSelected ? undefined : list);
}

async function handleImportCurrentSite(): Promise<void> {
  const domain = matchedCurrentSite.value?.domain ?? activeTabHost.value;
  if (!domain) return;
  await runImport([domain]);
}

async function handleAddCredential(): Promise<void> {
  const origin = newOrigin.value.trim();
  const username = newUsername.value.trim();
  const password = newPassword.value;
  if (!origin || !username || !password) {
    statusKind.value = "error";
    statusMessage.value = "Origin, username, and password are required.";
    return;
  }
  savingCred.value = true;
  try {
    await authRpc.saveCredential({ origin, username, password });
    newOrigin.value = "";
    newUsername.value = "";
    newPassword.value = "";
    showAddForm.value = false;
    statusKind.value = "ok";
    statusMessage.value = `Saved login for ${origin}.`;
    await loadCredentials();
  } catch (err) {
    statusKind.value = "error";
    statusMessage.value = `Failed to save credential: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    savingCred.value = false;
  }
}

async function handleDeleteCredential(id: string): Promise<void> {
  try {
    await authRpc.deleteCredential({ id });
    await loadCredentials();
  } catch (err) {
    statusKind.value = "error";
    statusMessage.value = err instanceof Error ? err.message : String(err);
  }
}

async function handleClearVault(): Promise<void> {
  try {
    await authRpc.deleteCredential({});
    await loadCredentials();
    statusKind.value = "info";
    statusMessage.value = "Cleared all saved logins.";
  } catch (err) {
    statusKind.value = "error";
    statusMessage.value = err instanceof Error ? err.message : String(err);
  }
}

watch(selectedProfileDir, (dir) => {
  void loadSites(dir);
});

onMounted(() => {
  void loadProfiles();
  void loadCredentials();
});
</script>

<template>
  <div class="ba-page">
    <div class="ba-header">
      <div>
        <h2 class="ba-title">Browser Accounts</h2>
        <p class="ba-subtitle">
          Import cookies and logins from local Chrome, Edge, or Firefox profiles, or manage saved autofill credentials.
        </p>
      </div>
      <div class="ba-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          class="ba-tab"
          :class="{ active: browserAccountsTab === 'import' }"
          :aria-selected="browserAccountsTab === 'import'"
          @click="browserAccountsTab = 'import'"
        >
          <span class="i-codicon-cloud-download" aria-hidden="true" />
          <span>Import from Browser</span>
        </button>
        <button
          type="button"
          role="tab"
          class="ba-tab"
          :class="{ active: browserAccountsTab === 'logins' }"
          :aria-selected="browserAccountsTab === 'logins'"
          @click="browserAccountsTab = 'logins'"
        >
          <span class="i-codicon-key" aria-hidden="true" />
          <span>Saved Logins ({{ credentials.length }})</span>
        </button>
      </div>
    </div>

    <div v-if="statusMessage" class="ba-status" :data-kind="statusKind">
      <span>{{ statusMessage }}</span>
      <button
        type="button"
        class="ba-icon-btn"
        aria-label="Dismiss status"
        @click="statusMessage = null"
      >
        <span class="i-codicon-close" aria-hidden="true" />
      </button>
    </div>

    <!-- Sub-tab 1: Import from Chrome -->
    <div v-if="browserAccountsTab === 'import'" class="ba-panel">
      <div v-if="activeTabHost && selectedProfileDir" class="ba-quick-banner">
        <div class="ba-quick-info">
          <span class="i-codicon-globe ba-quick-icon" aria-hidden="true" />
          <div>
            <div class="ba-quick-title">
              Current tab: <strong>{{ matchedCurrentSite?.domain ?? activeTabHost }}</strong>
            </div>
            <div class="ba-quick-meta">
              <template v-if="matchedCurrentSite">
                {{ matchedCurrentSite.cookieCount }} cookies
                <template v-if="matchedCurrentSite.loginCount > 0">
                  · {{ matchedCurrentSite.loginCount }} saved
                  {{ matchedCurrentSite.loginCount === 1 ? "login" : "logins" }}
                </template>
                found in selected Chrome profile
              </template>
              <template v-else>
                Import Chrome cookies &amp; logins for this site and reload the tab
              </template>
            </div>
          </div>
        </div>
        <button
          type="button"
          class="ba-btn primary"
          :disabled="importing"
          @click="handleImportCurrentSite"
        >
          <span class="i-codicon-key" aria-hidden="true" />
          <span>{{ importing ? "Importing..." : `Import ${matchedCurrentSite?.domain ?? activeTabHost}` }}</span>
        </button>
      </div>

      <div class="ba-toolbar">
        <div class="ba-profile-picker">
          <div class="ba-select-wrap">
            <select
              v-model="selectedProfileDir"
              class="ba-select"
              aria-label="Browser Profile"
              :disabled="loadingProfiles"
            >
              <option v-if="loadingProfiles" value="">Scanning browser profiles...</option>
              <option v-else-if="profiles.length === 0" value="">No browser profiles found</option>
              <option v-for="p in profiles" :key="p.dir" :value="p.dir">
                {{ formatProfileLabel(p) }}
              </option>
            </select>
            <span class="i-codicon-chevron-down ba-select-chevron" aria-hidden="true" />
          </div>
          <button
            type="button"
            class="ba-icon-btn"
            title="Refresh profiles & sites"
            aria-label="Refresh profiles & sites"
            :disabled="loadingProfiles || loadingSites"
            @click="loadProfiles"
          >
            <span class="i-codicon-refresh" aria-hidden="true" />
          </button>
        </div>

        <div class="ba-search-wrap">
          <span class="i-codicon-search ba-search-icon" aria-hidden="true" />
          <input
            v-model="siteSearch"
            type="text"
            class="ba-search-input"
            placeholder="Filter sites or accounts..."
          />
          <button
            v-if="siteSearch"
            type="button"
            class="ba-search-clear"
            aria-label="Clear search"
            @click="siteSearch = ''"
          >
            <span class="i-codicon-close" aria-hidden="true" />
          </button>
        </div>

        <div class="ba-checks">
          <label class="ba-check">
            <input v-model="importCookies" type="checkbox" />
            <span>Cookies</span>
          </label>
          <label class="ba-check" :title="isFirefoxProfile ? 'Firefox password import is not supported yet' : ''">
            <input v-model="importPasswords" type="checkbox" :disabled="isFirefoxProfile" />
            <span>Passwords</span>
          </label>
        </div>
      </div>

      <div class="ba-site-box">
        <div class="ba-site-box-head">
          <label class="ba-check">
            <input
              type="checkbox"
              :checked="allFilteredSelected"
              :disabled="filteredSites.length === 0"
              @change="toggleSelectAllFiltered"
            />
            <span>
              {{ filteredSites.length }}
              {{ filteredSites.length === 1 ? "site" : "sites" }}
              <template v-if="siteSearch"> matching "{{ siteSearch }}"</template>
            </span>
          </label>
          <div class="ba-site-box-actions">
            <span v-if="selectedCount > 0" class="ba-selected-count">
              {{ selectedCount }} selected
            </span>
            <button
              v-if="selectedCount > 0"
              type="button"
              class="ba-link-btn"
              @click="clearSelection"
            >
              Clear
            </button>
          </div>
        </div>

        <div v-if="loadingSites || loadingProfiles" class="ba-empty">
          Scanning Chrome sites...
        </div>
        <div v-else-if="filteredSites.length === 0" class="ba-empty">
          {{ sites.length === 0 ? "No sites found in this Chrome profile." : "No matching sites." }}
        </div>
        <ul v-else class="ba-site-list">
          <li
            v-for="site in filteredSites"
            :key="site.domain"
            class="ba-site-row"
            :class="{ selected: selectedDomains.has(site.domain) }"
            @click="toggleDomain(site.domain)"
          >
            <input
              type="checkbox"
              :checked="selectedDomains.has(site.domain)"
              @click.stop
              @change="toggleDomain(site.domain)"
            />
            <div class="ba-site-main">
              <span class="ba-site-domain">{{ site.domain }}</span>
              <span v-if="site.usernames.length > 0" class="ba-site-users">
                {{ site.usernames.join(", ") }}
              </span>
            </div>
            <div class="ba-site-badges">
              <span v-if="site.cookieCount > 0" class="ba-pill">
                {{ site.cookieCount }} {{ site.cookieCount === 1 ? "cookie" : "cookies" }}
              </span>
              <span v-if="site.loginCount > 0" class="ba-pill accent">
                {{ site.loginCount }} {{ site.loginCount === 1 ? "login" : "logins" }}
              </span>
            </div>
          </li>
        </ul>
      </div>

      <div class="ba-footer">
        <span class="ba-footer-hint">
          <template v-if="isFirefoxProfile">
            Firefox supports cookies import only.
          </template>
        </span>
        <div class="ba-footer-actions">
          <button
            type="button"
            class="ba-btn primary"
            :disabled="importing || !selectedProfileDir || selectedCount === 0"
            @click="handleImportSelected"
          >
            <span class="i-codicon-key" aria-hidden="true" />
            <span>
              {{
                importing
                  ? "Importing..."
                  : selectedCount > 0
                    ? `Import (${selectedCount} ${selectedCount === 1 ? "site" : "sites"})`
                    : "Select Sites to Import"
              }}
            </span>
          </button>
        </div>
      </div>
    </div>

    <!-- Sub-tab 2: Saved Logins -->
    <div v-else class="ba-panel">
      <div class="ba-toolbar">
        <div class="ba-search-wrap">
          <span class="i-codicon-search ba-search-icon" aria-hidden="true" />
          <input
            v-model="loginSearch"
            type="text"
            class="ba-search-input"
            placeholder="Filter saved logins..."
          />
          <button
            v-if="loginSearch"
            type="button"
            class="ba-search-clear"
            aria-label="Clear search"
            @click="loginSearch = ''"
          >
            <span class="i-codicon-close" aria-hidden="true" />
          </button>
        </div>

        <div class="ba-toolbar-right">
          <button type="button" class="ba-btn" @click="showAddForm = !showAddForm">
            <span :class="showAddForm ? 'i-codicon-close' : 'i-codicon-add'" aria-hidden="true" />
            <span>{{ showAddForm ? "Cancel" : "Add Login" }}</span>
          </button>
          <button
            v-if="credentials.length > 0"
            type="button"
            class="ba-btn danger"
            @click="handleClearVault"
          >
            Clear All
          </button>
        </div>
      </div>

      <form v-if="showAddForm" class="ba-add-form" @submit.prevent="handleAddCredential">
        <input
          v-model="newOrigin"
          type="text"
          class="ba-input"
          placeholder="Site URL (e.g. https://github.com)"
        />
        <input
          v-model="newUsername"
          type="text"
          class="ba-input"
          placeholder="Username or Email"
        />
        <input
          v-model="newPassword"
          type="password"
          class="ba-input"
          placeholder="Password"
        />
        <button type="submit" class="ba-btn primary" :disabled="savingCred">
          Save
        </button>
      </form>

      <div class="ba-site-box">
        <div v-if="filteredCredentials.length === 0" class="ba-empty">
          {{
            credentials.length === 0
              ? "No saved autofill logins yet. Import from Chrome or click Add Login."
              : "No matching saved logins."
          }}
        </div>
        <ul v-else class="ba-site-list">
          <li v-for="cred in filteredCredentials" :key="cred.id" class="ba-login-row">
            <div class="ba-site-main">
              <span class="ba-site-domain">{{ cred.hostname }}</span>
              <span class="ba-site-users">{{ cred.username }}</span>
            </div>
            <button
              type="button"
              class="ba-icon-btn danger"
              title="Delete saved login"
              aria-label="Delete saved login"
              @click="handleDeleteCredential(cred.id)"
            >
              <span class="i-codicon-trash" aria-hidden="true" />
            </button>
          </li>
        </ul>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ba-page {
  display: flex;
  flex-direction: column;
  gap: 14px;
  height: 100%;
  min-height: 0;
  color: var(--h-fg);
  font-size: 12px;
}

.ba-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.ba-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--h-strong);
}

.ba-subtitle {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--h-muted);
}

.ba-tabs {
  display: inline-flex;
  gap: 4px;
  padding: 2px;
  border-radius: 5px;
  border: 1px solid var(--h-border);
  background: var(--h-surface);
}

.ba-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--h-muted);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}

.ba-tab:hover {
  color: var(--h-strong);
}

.ba-tab.active {
  background: var(--h-selected);
  color: var(--h-strong);
}

.ba-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 4px;
  border: 1px solid var(--h-border);
  background: var(--h-surface);
  font-size: 12px;
}

.ba-status[data-kind="ok"] {
  border-color: var(--h-green);
  color: var(--h-green);
}

.ba-status[data-kind="error"] {
  border-color: var(--h-error-border);
  background: var(--h-error-bg);
  color: var(--h-red);
}

.ba-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  flex: 1;
  min-height: 0;
}

.ba-quick-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 5px;
  border: 1px solid var(--h-selection-border);
  background: color-mix(in srgb, var(--h-accent) 10%, var(--h-surface));
  flex-wrap: wrap;
}

.ba-quick-info {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.ba-quick-icon {
  font-size: 18px;
  color: var(--h-accent);
  flex-shrink: 0;
}

.ba-quick-title {
  color: var(--h-strong);
  font-size: 12.5px;
}

.ba-quick-meta {
  color: var(--h-muted);
  font-size: 11.5px;
  margin-top: 2px;
}

.ba-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.ba-profile-picker {
  display: flex;
  align-items: center;
  gap: 4px;
}

.ba-select-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.ba-select {
  appearance: none;
  -webkit-appearance: none;
  height: 28px;
  padding: 0 28px 0 10px;
  border-radius: 4px;
  border: 1px solid var(--h-control-border);
  background: var(--h-input);
  color: var(--h-fg);
  font-size: 12px;
  line-height: 26px;
  cursor: pointer;
  outline: none;
}

.ba-select-chevron {
  position: absolute;
  right: 8px;
  font-size: 13px;
  color: var(--h-muted);
  pointer-events: none;
}

.ba-input {
  height: 28px;
  padding: 0 8px;
  border-radius: 4px;
  border: 1px solid var(--h-control-border);
  background: var(--h-input);
  color: var(--h-fg);
  font-size: 12px;
  outline: none;
}

.ba-select:focus,
.ba-input:focus {
  border-color: var(--h-selection-border);
}

.ba-search-wrap {
  position: relative;
  flex: 1;
  min-width: 180px;
  display: flex;
  align-items: center;
}

.ba-search-icon {
  position: absolute;
  left: 8px;
  color: var(--h-muted);
  font-size: 13px;
  pointer-events: none;
}

.ba-search-input {
  width: 100%;
  height: 28px;
  padding: 0 26px 0 26px;
  border-radius: 4px;
  border: 1px solid var(--h-control-border);
  background: var(--h-input);
  color: var(--h-fg);
  font-size: 12px;
  outline: none;
}

.ba-search-input:focus {
  border-color: var(--h-selection-border);
}

.ba-search-clear {
  position: absolute;
  right: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--h-muted);
  cursor: pointer;
}

.ba-search-clear:hover {
  color: var(--h-strong);
  background: var(--h-hover);
}

.ba-checks,
.ba-toolbar-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.ba-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  user-select: none;
}

.ba-site-box {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 220px;
  max-height: 440px;
  border: 1px solid var(--h-border);
  border-radius: 5px;
  background: var(--h-surface);
  overflow: hidden;
}

.ba-site-box-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 10px;
  border-bottom: 1px solid var(--h-border);
  background: var(--h-raised);
  font-size: 11.5px;
  color: var(--h-muted);
}

.ba-site-box-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ba-selected-count {
  color: var(--h-strong);
  font-weight: 500;
}

.ba-link-btn {
  border: none;
  background: transparent;
  color: var(--h-accent);
  font-size: 11.5px;
  cursor: pointer;
  padding: 0;
}

.ba-site-list {
  list-style: none;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  flex: 1;
}

.ba-site-row,
.ba-login-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 10px;
  border-bottom: 1px solid var(--h-border);
}

.ba-site-row {
  cursor: pointer;
}

.ba-site-row:last-child,
.ba-login-row:last-child {
  border-bottom: none;
}

.ba-site-row:hover,
.ba-login-row:hover {
  background: var(--h-hover);
}

.ba-site-row.selected {
  background: color-mix(in srgb, var(--h-accent) 10%, transparent);
}

.ba-site-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 8px;
  overflow: hidden;
}

.ba-site-domain {
  font-weight: 500;
  color: var(--h-strong);
  white-space: nowrap;
}

.ba-site-users {
  color: var(--h-muted);
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ba-site-badges {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.ba-pill {
  padding: 1px 7px;
  border-radius: 10px;
  background: var(--h-code);
  color: var(--h-muted);
  font-size: 11px;
}

.ba-pill.accent {
  background: color-mix(in srgb, var(--h-accent) 16%, transparent);
  color: var(--h-accent);
}

.ba-empty {
  padding: 28px 16px;
  text-align: center;
  color: var(--h-muted);
  font-size: 12px;
}

.ba-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.ba-footer-hint {
  font-size: 11px;
  color: var(--h-muted);
}

.ba-footer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ba-add-form {
  display: grid;
  grid-template-columns: 1.2fr 1fr 1fr auto;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--h-border);
  border-radius: 5px;
  background: var(--h-surface);
}

.ba-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 12px;
  border-radius: 4px;
  border: 1px solid var(--h-control-border);
  background: var(--h-raised);
  color: var(--h-fg);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}

.ba-btn:hover:not(:disabled) {
  background: var(--h-hover);
  color: var(--h-strong);
}

.ba-btn.primary {
  border-color: transparent;
  background: var(--h-button);
  color: #ffffff;
}

.ba-btn.primary:hover:not(:disabled) {
  background: var(--h-button-hover);
  color: #ffffff;
}

.ba-btn.danger {
  color: var(--h-red);
}

.ba-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.ba-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--h-muted);
  cursor: pointer;
}

.ba-icon-btn:hover:not(:disabled) {
  background: var(--h-hover);
  color: var(--h-strong);
}

.ba-icon-btn.danger:hover:not(:disabled) {
  color: var(--h-red);
}

.ba-icon-btn:disabled {
  opacity: 0.4;
  cursor: default;
}
</style>
