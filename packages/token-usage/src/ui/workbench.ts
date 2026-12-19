// @unocss-include
import { ChatComposerToolbarRightSlot } from "@harness/chat-composer/ui";
import { defineSetup, inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { watchEffect } from "vue";
import {
  formatCacheHitRate,
  formatCompactTokens,
  formatCostSummary,
  formatCostText,
} from "./format.ts";
import { UiTokenUsageService, type AnalyticsFocusRequest } from "./service.ts";
import SessionUsagePill from "./SessionUsagePill.vue";

export const useTokenUsageComposerSlot = defineSetup(() => {
  ChatComposerToolbarRightSlot.use(SessionUsagePill);
});

export const useTokenUsageStatusBar = defineSetup(() => {
  const tokenUsage = inject(UiTokenUsageService);
  const statusItem = inject(UiStatusBarService).useItem({
    id: "harness.token-usage.today",
    alignment: "right",
    priority: 60,
  });
  statusItem.name = "Token Usage";
  statusItem.command = "tokenUsage.openAnalytics";

  watchEffect(() => {
    const today = tokenUsage.today.value;
    statusItem.visible = true;
    if (!today || today.calls === 0) {
      statusItem.text = "$(graph-line) Usage";
      statusItem.tooltip = "Token Usage\nNo usage recorded today";
      return;
    }

    const tokensText = formatCompactTokens(today.processedTokens);
    const costSummary = formatCostSummary(today.costByCurrency, today.unpricedCalls);
    const costText = formatCostText(today.costByCurrency, today.unpricedCalls);
    const hasPricedCost = !costSummary.unpricedOnly && costSummary.text !== "—";

    statusItem.text = hasPricedCost
      ? `$(graph-line) ${costText}`
      : `$(graph-line) ${tokensText}`;

    const callsLabel = today.calls === 1 ? "1 call" : `${today.calls} calls`;
    const cachePart =
      today.cacheHitRate !== undefined ? ` · ${formatCacheHitRate(today.cacheHitRate)} cache` : "";
    statusItem.tooltip = hasPricedCost
      ? `Today: ${costText} · ${tokensText} tokens · ${callsLabel}${cachePart}`
      : `Today: ${tokensText} tokens · ${callsLabel}${cachePart}`;
  });
});

export const useTokenUsageCommands = defineSetup(() => {
  const tokenUsage = inject(UiTokenUsageService);
  inject(UiCommandsService).useCommand(
    "tokenUsage.openAnalytics",
    (focus?: AnalyticsFocusRequest) => {
      tokenUsage.openAnalytics(focus);
    },
    {
      title: "Token Usage: Open Analytics",
      icon: "i-codicon-graph-line",
    },
  );
});
