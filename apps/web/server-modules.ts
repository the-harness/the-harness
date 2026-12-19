import { isRunnableDevEnvironment, type ViteDevServer } from "vite-plus";

export function createServerModuleLoader(server: ViteDevServer) {
  return async <T>(url: string): Promise<T> => {
    const ssrEnv = server.environments.ssr;
    const runner = ssrEnv && isRunnableDevEnvironment(ssrEnv) ? ssrEnv.runner : undefined;
    if (!runner) return (await server.ssrLoadModule(url)) as T;
    // Vite invalidates the importers of an updated module on the server even when the runner
    // applied the update; importing again would evaluate them a second time beside the old ones.
    // The cached promise rejects when evaluation threw, while `exports` would be partial.
    const cached = runner.evaluatedModules.getModuleByUrl(url)?.promise;
    return (await (cached ?? runner.import(url))) as T;
  };
}

export async function getLoadedServerModule<T>(server: ViteDevServer, url: string): Promise<T | undefined> {
  const ssr = server.environments.ssr;
  if (!ssr || !isRunnableDevEnvironment(ssr)) return undefined;
  return ssr.runner.evaluatedModules.getModuleByUrl(url)?.promise;
}
