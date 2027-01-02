import { BrowserSession, type BrowserOpenMode } from "@harness/browser";
import { normalizeBrowserAddress } from "@harness/browser-proxy/contract";
import { BuiltinSkillsService } from "@harness/builtin-skills";
import { defineSetup, optionalInject } from "@harness/di";
import { ImageBlock, TextBlock } from "@harness/llm";
import { usePtcNamespace } from "@harness/ptc-namespaces/setups";
import BROWSER_SKILL_CONTENT from "./SKILL.md?raw";
import { formatAXSnapshot, formatMarkdownSnapshot } from "./format.ts";
import {
  assertNoPendingDialog,
  clip,
  createBrowserTargetContext,
  createOwnedTab,
  executeAct,
  executeEval,
  executeNavigate,
  pageMeta,
  SCREENSHOT_MAX_WIDTH,
  sessionSummary,
  wrapStructuredCdpError,
} from "./runtime.ts";

const BROWSER_DECLARATIONS = `// Read the \`browser\` skill via SkillFs before using Browser.
declare const Browser: ...;`;

export const useBrowserSkill = defineSetup(() => {
  optionalInject(BuiltinSkillsService)?.useSkill("browser", {
    "SKILL.md": BROWSER_SKILL_CONTENT,
  });
});

export const useBrowserPtcNamespace = defineSetup(() => {
  const targetCtx = createBrowserTargetContext();
  if (!targetCtx) return;

  const { directSession, sessionManager, ownerId, resolveTarget } = targetCtx;

  usePtcNamespace({
    name: "Browser",
    description: "Control and inspect built-in browser tabs",
    declarations: BROWSER_DECLARATIONS,
    create: (ctx) => ({
      async open(rawUrl?: string, options: { mode?: BrowserOpenMode } = {}) {
        ctx.signal.throwIfAborted();
        if (directSession && !sessionManager) {
          if (rawUrl) {
            await directSession.navigate(normalizeBrowserAddress(rawUrl));
            ctx.signal.throwIfAborted();
          }
          return sessionSummary(directSession);
        }
        const url = rawUrl ? normalizeBrowserAddress(rawUrl) : undefined;
        const scope = await createOwnedTab(sessionManager!, ownerId, { url, mode: options.mode });
        await scope.ready();
        ctx.signal.throwIfAborted();
        return sessionSummary(scope.get(BrowserSession));
      },

      async navigate(
        tabId: string,
        options: { action: "goto" | "back" | "forward" | "reload"; url?: string },
      ) {
        ctx.signal.throwIfAborted();
        const { session } = await resolveTarget(tabId, false);
        ctx.signal.throwIfAborted();
        return executeNavigate(session, { ...options, signal: ctx.signal });
      },

      async inspectAx(
        tabId: string,
        options: {
          ref?: string;
          interactive?: boolean;
          query?: string;
          offset?: number;
          maxChars?: number;
          waitForText?: string;
          timeoutMs?: number;
        } = {},
      ): Promise<void> {
        const { session, ax } = await resolveTarget(tabId);
        ctx.signal.throwIfAborted();
        assertNoPendingDialog(session);
        if (!ax) throw new Error("Page observation is unavailable.");
        const tree = await ax.observe({
          ref: options.ref,
          waitForText: options.waitForText,
          timeoutMs: options.timeoutMs,
        });
        ctx.signal.throwIfAborted();
        const text = formatAXSnapshot(tree, {
          ...pageMeta(session),
          dialogs: session.dialogs.value,
          pendingDialog: session.pendingDialog.value,
          interactiveOnly: options.interactive,
          query: options.query,
          offset: options.offset,
          maxChars: options.maxChars,
        });
        ctx.log({
          type: "inspect",
          op: "inspectAx",
          blocks: [TextBlock.create({ text })],
        });
      },

      async inspectMarkdown(
        tabId: string,
        options: { ref?: string; maxChars?: number } = {},
      ): Promise<void> {
        const { session, ax } = await resolveTarget(tabId);
        ctx.signal.throwIfAborted();
        assertNoPendingDialog(session);
        if (!ax) throw new Error("Page observation is unavailable.");
        const md = await ax.extractMarkdown({
          ref: options.ref,
          maxChars: options.maxChars ?? 20_000,
        });
        ctx.signal.throwIfAborted();
        ctx.log({
          type: "inspect",
          op: "inspectMarkdown",
          blocks: [TextBlock.create({ text: formatMarkdownSnapshot(md, pageMeta(session)) })],
        });
      },

      async inspectScreenshot(
        tabId: string,
        options: {
          ref?: string;
          fullPage?: boolean;
          format?: "png" | "jpeg";
          quality?: number;
        } = {},
      ): Promise<void> {
        const { session } = await resolveTarget(tabId);
        ctx.signal.throwIfAborted();
        assertNoPendingDialog(session);
        try {
          const shot = await session.screenshot({
            format: options.format ?? "jpeg",
            quality: options.quality ?? 0.8,
            fullPage: options.fullPage,
            ref: options.ref,
            maxWidth: SCREENSHOT_MAX_WIDTH,
          });
          const header = `Title: ${clip(shot.title || session.title.value || "(untitled)", 300)} | URL: ${clip(shot.url || session.url.value, 2048)} | Size: ${shot.width}x${shot.height}`;
          const notice = shot.fullImagePath
            ? `\nFull-resolution screenshot saved to: ${shot.fullImagePath}`
            : "";
          ctx.log({
            type: "inspect",
            op: "inspectScreenshot",
            blocks: [
              TextBlock.create({ text: header + notice }),
              ImageBlock.create({
                mimeType: shot.mimeType,
                data: shot.data,
                width: shot.width,
                height: shot.height,
                detail: "high",
              }),
            ],
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (
            message.startsWith("STALE_REF:") ||
            message.startsWith("UNACTIONABLE:") ||
            message.startsWith("DIALOG_OPEN:")
          ) {
            wrapStructuredCdpError(session, error, options.ref);
          }
          throw error;
        }
      },

      async readConsole(
        tabId: string,
        options: { level?: "all" | "errors" | "network"; limit?: number } = {},
      ) {
        const { session } = await resolveTarget(tabId);
        ctx.signal.throwIfAborted();
        return session.getConsoleLogs({
          level: options.level,
          limit: options.limit ?? 50,
        });
      },

      async act(tabId: string, actionInput: Record<string, unknown> & { action: string }) {
        const { session, ax } = await resolveTarget(tabId);
        ctx.signal.throwIfAborted();
        return executeAct(session, ax, sessionManager, actionInput, ctx.signal);
      },

      async eval<T = unknown>(
        tabId: string,
        code: string,
        options: { ref?: string; args?: readonly unknown[]; timeoutMs?: number } = {},
      ): Promise<T> {
        const { session, ax } = await resolveTarget(tabId);
        ctx.signal.throwIfAborted();
        const result = await executeEval<T>(session, ax, { code, ...options });
        ctx.signal.throwIfAborted();
        if (!result.ok) {
          throw new Error(result.error?.message ?? "Page evaluation failed");
        }
        return result.value as T;
      },
    }),
  });
});
