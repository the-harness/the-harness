import { isAbsolute, relative, sep } from "node:path";
import * as agentPreset from "@harness/agent-preset";
import * as di from "@harness/di";
import * as llm from "@harness/llm";
import * as rpc from "@harness/rpc";
import * as sessionCatalog from "@harness/session-catalog";
import * as sessionManager from "@harness/session-manager";
import * as subagent from "@harness/subagent";
import * as toolCall from "@harness/tool-call";
import * as variants from "@harness/variants";
import * as workspaceCatalog from "@harness/workspace-catalog";
import * as reactivity from "reactivity";
import {
  createRunnableDevEnvironment,
  createServer,
  isRunnableDevEnvironment,
  normalizePath,
  type ViteDevServer,
} from "vite-plus";
import { ESModulesEvaluator, type EvaluatedModuleNode, type ModuleRunnerContext } from "vite-plus/module-runner";
import * as zod from "zod";

const hostModulePrefix = "\0harness-host:";
const hostNamespaces = {
  "@harness/agent-preset": agentPreset,
  "@harness/di": di,
  "@harness/llm": llm,
  "@harness/rpc": rpc,
  "@harness/session-catalog": sessionCatalog,
  "@harness/session-manager": sessionManager,
  "@harness/subagent": subagent,
  "@harness/tool-call": toolCall,
  "@harness/variants": variants,
  "@harness/workspace-catalog": workspaceCatalog,
  reactivity,
  zod,
};
const hostModules = new Map<string, Record<string, unknown>>(
  Object.entries(hostNamespaces).map(([id, namespace]) => [hostModulePrefix + id, namespace]),
);

class PluginEvaluator extends ESModulesEvaluator {
  override async runInlinedModule(context: ModuleRunnerContext, code: string, module?: Readonly<EvaluatedModuleNode>) {
    const namespace = module && hostModules.get(module.id);
    if (!namespace) return super.runInlinedModule(context, code);

    // DI resolves services by constructor identity, and cleanup uses the host's EffectScope.
    for (const name of Object.keys(namespace)) {
      context.__vite_ssr_exportName__(name, () => namespace[name]);
    }
  }
}

export function createPluginLoader() {
  let server: Promise<ViteDevServer> | undefined;

  return {
    async load(entry: string, root: string): Promise<unknown> {
      server ??= createServer({
        configFile: false,
        envDir: false,
        publicDir: false,
        appType: "custom",
        server: { middlewareMode: true, ws: false, watch: null },
        optimizeDeps: { noDiscovery: true, include: [] },
        ssr: { noExternal: Object.keys(hostNamespaces) },
        oxc: { decorator: { legacy: true } },
        plugins: [{
          name: "harness:plugin-host-modules",
          enforce: "pre",
          resolveId(id) {
            const hostId = hostModulePrefix + id;
            if (hostModules.has(hostId)) return hostId;
          },
          load(id) {
            if (hostModules.has(id)) return "";
          },
        }],
        environments: {
          ssr: {
            dev: {
              createEnvironment: (name, config) => createRunnableDevEnvironment(name, config, {
                runnerOptions: { evaluator: new PluginEvaluator() },
              }),
            },
          },
        },
      });
      const { environments } = await server;
      const ssr = environments.ssr;
      if (!ssr || !isRunnableDevEnvironment(ssr)) throw new Error("The plugin runner is unavailable.");
      const { moduleGraph, runner } = ssr;
      const files = [...moduleGraph.fileToModulesMap.keys()].filter((file) => {
        const path = relative(root, file);
        return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
      });
      for (const file of files) {
        for (const mod of moduleGraph.getModulesByFile(file) ?? []) moduleGraph.invalidateModule(mod);
        for (const mod of runner.evaluatedModules.getModulesByFile(file) ?? []) {
          runner.evaluatedModules.invalidateModule(mod);
        }
      }
      return runner.import(normalizePath(entry));
    },
    close(): void {
      void server?.then((vite) => vite.close()).catch((error) => console.error(error));
    },
  };
}
