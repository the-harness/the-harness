import { onServiceInit } from "@harness/di";
import { SqliteService } from "@harness/sqlite";
import { kimiPluginSettingsTable } from "./schema.ts";
import { computed, ref, type ComputedRef } from "reactivity";
import { z } from "zod";
import {
  DEFAULT_KIMI_MARKETPLACE_URL,
  type KimiMarketplaceConfig,
  type KimiMarketplaceEntry,
} from "./types.ts";

export { DEFAULT_KIMI_MARKETPLACE_URL };
const MARKETPLACE_FETCH_TIMEOUT_MS = 10_000;

const MarketplaceEntrySchema = z.object({
  id: z.string().min(1),
  displayName: z.string().min(1),
  source: z.string().min(1),
  version: z.string().optional(),
  description: z.string().optional(),
  shortDescription: z.string().optional(),
  iconUrl: z.string().optional(),
  sha256sum: z.string().optional(),
  platforms: z.array(z.string()).readonly().optional(),
  clients: z.array(z.string()).readonly().optional(),
});

const MarketplaceResponseSchema = z.object({
  plugins: z.array(MarketplaceEntrySchema).readonly(),
});

function currentMarketplacePlatform(): string {
  switch (process.platform) {
    case "darwin":
      return "macos";
    case "win32":
      return "windows";
    default:
      return process.platform;
  }
}

export async function fetchKimiMarketplace(
  url = process.env.KIMI_CODE_PLUGIN_MARKETPLACE_URL || DEFAULT_KIMI_MARKETPLACE_URL,
): Promise<readonly KimiMarketplaceEntry[]> {
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(MARKETPLACE_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch Kimi marketplace (${response.status} ${response.statusText}).`);
  }
  const json: unknown = await response.json();
  const parsed = MarketplaceResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error("Invalid Kimi marketplace response.");
  }
  const platform = currentMarketplacePlatform();
  return parsed.data.plugins.filter((entry) => {
    if (entry.platforms && !entry.platforms.includes(platform)) return false;
    return true;
  });
}

export interface MarketplaceController {
  readonly config: ComputedRef<KimiMarketplaceConfig>;
  setConfig(patch: Partial<KimiMarketplaceConfig>): void;
  setUpdateChecker(checker: (() => Promise<number>) | undefined): void;
  checkUpdates(): Promise<number>;
}

interface StoredController {
  readonly controller: MarketplaceController;
  readonly ready: () => Promise<void>;
}

const controllers = new WeakMap<SqliteService, StoredController>();

export function getMarketplaceController(db: SqliteService): MarketplaceController {
  let entry = controllers.get(db);
  if (!entry) {
    const marketplaceUrl = ref(
      process.env.KIMI_CODE_PLUGIN_MARKETPLACE_URL || DEFAULT_KIMI_MARKETPLACE_URL,
    );
    const autoUpdate = ref(true);
    let updateChecker: (() => Promise<number>) | undefined;
    let initPromise: Promise<void> | undefined;

    const ready = () =>
      (initPromise ??= (async () => {
        await db.ensureTable(kimiPluginSettingsTable);
        for (const row of await db.read<{ key: string; value: string }>(
          "SELECT key, value FROM kimi_plugin_settings",
        )) {
          if (row.key === "marketplaceUrl" && row.value) marketplaceUrl.value = row.value;
          if (row.key === "autoUpdate") autoUpdate.value = row.value !== "false";
        }
      })());

    const controller: MarketplaceController = {
      config: computed(() => ({
        marketplaceUrl: marketplaceUrl.value,
        autoUpdate: autoUpdate.value,
      })),
      setConfig(patch) {
        if (patch.marketplaceUrl !== undefined) {
          const nextUrl = patch.marketplaceUrl.trim() || DEFAULT_KIMI_MARKETPLACE_URL;
          marketplaceUrl.value = nextUrl;
          db.write(
            "INSERT INTO kimi_plugin_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            "marketplaceUrl",
            nextUrl,
          );
        }
        if (patch.autoUpdate !== undefined) {
          autoUpdate.value = patch.autoUpdate;
          db.write(
            "INSERT INTO kimi_plugin_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            "autoUpdate",
            String(patch.autoUpdate),
          );
        }
      },
      setUpdateChecker(checker) {
        updateChecker = checker;
      },
      checkUpdates() {
        return updateChecker ? updateChecker() : Promise.resolve(0);
      },
    };

    entry = { controller, ready };
    controllers.set(db, entry);
  }

  const load = entry.ready;
  onServiceInit(load);
  return entry.controller;
}
