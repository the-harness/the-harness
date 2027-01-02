import { stripTypeScriptTypes } from "node:module";
import { defineSetup, inject, useServices } from "@harness/di";
import { FsService } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import { TextBlock } from "@harness/llm";
import { type PtcExecutionContext } from "@harness/ptc-namespaces";
import { usePtcNamespace } from "@harness/ptc-namespaces/setups";
import {
  createReadCapabilities,
  createWriteCapabilities,
  fsDeclaration,
} from "@harness/the-tools";
import { PtcSnippetFsPath, normalizeSnippetPath } from "./fs-path.ts";
import { createPtcSnippetFsProvider } from "./fs-provider.ts";
import { PtcSnippetsService } from "./service.ts";

const PTC_SNIPPETS_DECLARATIONS = `/**
 * Persistent, forkable session-scoped module store (use instead of Scratch for reusable code across \`run_code\` steps).
 * - Write reusable helpers with ESM \`export\` / \`export default\` (do not use \`module.exports\` or static \`import\`; use \`await PtcSnippets.import(path)\` inside modules too).
 * - \`.ts\`/\`.mts\` files support type-only annotations (no \`enum\`/\`namespace\`/parameter properties); \`.js\`/\`.mjs\`/\`.json\` are also supported.
 * - Call \`await PtcSnippets.ls()\` if you need to discover existing snippets (e.g. after compaction).
 */
declare const PtcSnippets: FsReadCapabilities & FsWriteCapabilities & {
  /** Load and evaluate a snippet module (returns its exports object, or parsed JSON for .json). */
  import(path: string): Promise<any>;
};`;

export const usePtcSnippetsServices = defineSetup(() => {
  useServices([PtcSnippetsService]);
});

export const usePtcSnippetsProvider = defineSetup(() => {
  inject(FsService).useProvider(createPtcSnippetFsProvider(inject(PtcSnippetsService)));
});

export const usePtcSnippetsNamespace = defineSetup(() => {
  const fs = inject(FsService);
  const harnessId = inject(HarnessIdentityService).id;
  const service = inject(PtcSnippetsService);

  usePtcSnippetsProvider();

  const resolvePath = (rawPath: string) =>
    PtcSnippetFsPath.create({
      path: normalizeSnippetPath(rawPath),
      harnessId,
      sessionId: service.sessionId,
    });

  usePtcNamespace({
    name: "PtcSnippets",
    description:
      "Persistent, forkable session snippet filesystem (use PtcSnippets.import(path) to load .ts/.js/.mjs/.json modules)",
    declarations: PTC_SNIPPETS_DECLARATIONS,
    requires: [fsDeclaration],
    create: (ctx: PtcExecutionContext) => {
      const moduleCache = new Map<string, Promise<Record<string, unknown>>>();
      const loading = new Set<string>();

      return {
        ...createReadCapabilities({ fs, resolvePath, ctx }),
        ...createWriteCapabilities({ fs, resolvePath, ctx }),
        async import(path: string): Promise<unknown> {
          if (!ctx.evaluateModule) {
            throw new Error("PtcSnippets.import is not supported in this execution context");
          }
          const target = resolvePath(path);
          const key = target.path;
          if (key === "") {
            throw new Error("PtcSnippets.import requires a file path");
          }
          if (loading.has(key)) {
            throw new Error(`Circular import detected in PtcSnippets: ${key}`);
          }
          const cached = moduleCache.get(key);
          if (cached !== undefined) {
            return await cached;
          }

          const loadPromise = (async () => {
            const { bytes } = await fs.read(target, undefined, ctx.signal);
            let source = Buffer.from(bytes).toString("utf8");
            if (key.endsWith(".json")) {
              return JSON.parse(source) as Record<string, unknown>;
            }
            if (key.endsWith(".ts") || key.endsWith(".mts")) {
              source = stripTypeScriptTypes(source, { mode: "strip" });
            }
            return await ctx.evaluateModule!({
              filename: target.display,
              source,
            });
          })();

          loading.add(key);
          moduleCache.set(key, loadPromise);
          try {
            const mod = await loadPromise;
            ctx.log({
              type: "info",
              op: "import",
              blocks: [TextBlock.create({ text: target.path })],
            });
            return mod;
          } catch (err) {
            moduleCache.delete(key);
            ctx.log({
              type: "error",
              op: "import",
              blocks: [
                TextBlock.create({
                  text: `${target.path}: ${err instanceof Error ? err.message : String(err)}`,
                }),
              ],
            });
            throw err;
          } finally {
            loading.delete(key);
          }
        },
      };
    },
  });
});
