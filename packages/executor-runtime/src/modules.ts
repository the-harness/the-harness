import { CurrentScope, inject, optionalInject, type Scope } from "@harness/di";
import { ExecutorModuleContract } from "@harness/executor-manager/contract";
import { RemotePackageClient, type RemotePackageDescriptor } from "@harness/remote-package/client";
import { RpcServerService } from "@harness/rpc";
import { onScopeDispose } from "reactivity";

// Extensible interface: W modules register services and session setups in their own scope.
export interface ExecutorModule {
  setup?(): void;
}

export function useExecutorModules(): void {
  const packages = optionalInject(RemotePackageClient);
  if (!packages) return;
  const root = inject(CurrentScope);
  const loaded = new Map<string, Promise<Scope>>();

  const load = async (key: string, descriptor: RemotePackageDescriptor): Promise<Scope> => {
    const mod = await packages.load<ExecutorModule>(descriptor);
    const scope = root.createChild({ id: `executor-module:${key}` });
    try {
      if (mod.setup) scope.setup(mod.setup);
      await scope.ready();
      return scope;
    } catch (error) {
      scope.dispose();
      throw error;
    }
  };

  onScopeDispose(() => {
    for (const pending of loaded.values()) {
      void pending.then((scope) => scope.dispose(), () => {});
    }
  });
  inject(RpcServerService).useHandlers(ExecutorModuleContract, {
    async load(descriptor) {
      const key = `${descriptor.id}@${descriptor.revision}`;
      let pending = loaded.get(key);
      if (!pending) {
        pending = load(key, descriptor).catch((error) => {
          loaded.delete(key);
          throw error;
        });
        loaded.set(key, pending);
      }
      await pending;
    },
  });
}
