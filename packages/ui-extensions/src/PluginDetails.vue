<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: EditorTabs, ActionBar, Button. Adaptation: extension identity and management actions above host-specific installation details. -->
<script setup lang="ts">
import { computed } from "vue";
import { Button, Notice } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { MenuAction } from "@harness/ui-menu";
import { TabContext } from "@harness/ui-workbench";
import type { PluginDetailsTab } from "./details-tab.ts";
import { resolvePluginMenu } from "./menus.ts";
import { UiExtensionsService } from "./service.ts";

const plugins = useService(UiExtensionsService);
const { descriptor } = useService(TabContext<PluginDetailsTab>);
const plugin = computed(() => plugins.plugins.value?.find((item) => item.id === descriptor.pluginId));
const busy = computed(() => plugin.value?.state === "loading");
const menu = computed(() => plugin.value && resolvePluginMenu(plugins, plugin.value));
</script>

<template>
  <article class="plugin-details">
    <template v-if="plugin">
      <header class="plugin-header">
        <div class="plugin-icon" aria-hidden="true">
          <img v-if="plugin.iconUrl" :src="plugin.iconUrl" alt="" class="plugin-icon-img" />
          <span v-else :class="plugin.source.icon()" />
        </div>
        <div class="plugin-identity">
          <div class="plugin-title">
            <h2>{{ plugin.name }}</h2>
            <span :aria-label="`Installed version ${plugin.version}`">{{ plugin.version }}</span>
          </div>
          <code v-if="plugin.id !== plugin.source.reference()" class="plugin-identifier">{{ plugin.id }}</code>
          <p v-if="plugin.description" class="plugin-description">{{ plugin.description }}</p>
          <div class="plugin-actions" role="group" aria-label="Extension management">
            <Button v-for="item in menu?.primary" :key="item.id" variant="primary"
              :disabled="item.disabled" @click="item.run()">{{ item.label }}</Button>
            <template v-for="group in menu?.manage" :key="group.id">
              <Button v-for="{ item } in group.items" :key="item.id" :disabled="item.disabled"
                @click="item instanceof MenuAction && item.run()">{{ item.label }}</Button>
            </template>
          </div>
          <p v-if="busy" class="plugin-status" role="status">Loading…</p>
        </div>
      </header>
      <section class="plugin-installation">
        <h3>Installation</h3>
        <dl>
          <dt>Source</dt>
          <dd><code>{{ plugin.source.reference() }}</code></dd>
          <dt>Active version</dt><dd>{{ plugin.activeVersion ?? 'Inactive' }}</dd>
        </dl>
        <Notice v-if="plugin.error" severity="error" variant="banner" class="plugin-error">
          <pre>{{ plugin.error }}</pre>
        </Notice>
      </section>
      <component v-for="(Section, index) in plugins.detailSections" :key="index" :is="Section" :plugin="plugin" />
    </template>
    <p v-else>Extension is unavailable.</p>
  </article>
</template>

<style scoped>
.plugin-details {
  height: 100%;
  overflow: auto;
  padding: clamp(16px, 3vw, 36px);
  background: var(--bg);
}
.plugin-header {
  display: flex;
  align-items: flex-start;
  gap: 18px;
  padding-block: 0 22px;
  border-bottom: 1px solid var(--border);
  --plugin-icon-color: var(--accent);
}
.plugin-icon {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: clamp(48px, 7vw, 80px);
  aspect-ratio: 1;
  background: color-mix(in srgb, var(--plugin-icon-color) 13%, var(--bg));
  color: var(--plugin-icon-color);
  border-radius: 12px;
  font-size: clamp(28px, 4vw, 50px);
  overflow: hidden;
}
.plugin-icon-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.plugin-identity { min-width: 0; }
.plugin-title { display: flex; align-items: baseline; flex-wrap: wrap; gap: 3px 9px; }
.plugin-title h2 { margin: 0; color: var(--strong); font-size: 26px; line-height: 1.2; font-weight: 600; overflow-wrap: anywhere; }
.plugin-title > span, .plugin-identifier { color: var(--muted); font-size: 12px; }
.plugin-identifier { display: block; margin-top: 4px; overflow-wrap: anywhere; }
.plugin-description { margin: 9px 0 0; overflow-wrap: anywhere; }
.plugin-actions { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 12px; }
.plugin-status { display: flex; align-items: center; gap: 4px; margin: 8px 0 0; color: var(--modified); }
.plugin-installation { padding-top: 17px; }
.plugin-installation h3 { margin: 0 0 10px; color: var(--strong); font-size: 13px; font-weight: 600; }
.plugin-installation dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 7px 18px; margin: 0; }
.plugin-installation dt { color: var(--muted); }
.plugin-installation dd { margin: 0; overflow-wrap: anywhere; }
.plugin-error { margin-top: 14px; }
.plugin-error pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
