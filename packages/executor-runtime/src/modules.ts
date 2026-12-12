import { CurrentScope, inject, type Scope } from "@harness/di";
import { ExecutorModuleContract } from "@harness/executor-manager";
import {
  RemotePackageClient,
  type RemotePackageDescriptor,
} from "@harness/remote-package/client";
import { RpcServerService } from "@harness/rpc";
import { onScopeDispose } from "reactivity";

export { ExecutorModuleContract };

export interface ExecutorModule {
  setup?(): void;
}

export class ExecutorModuleService {
  private readonly currentScope = inject(CurrentScope);
  private readonly remotePackages = inject(RemotePackageClient);
  private readonly loaded = new Map<string, Promise<Scope>>();

  constructor() {
    onScopeDispose(() => {
      const pending = [...this.loaded.values()];
      this.loaded.clear();
      for (const promise of pending) {
        void promise.then((scope) => scope.dispose(), () => {});
      }
    });
  }

  async load(descriptor: RemotePackageDescriptor): Promise<void> {
    const key = `${descriptor.id}@${descriptor.revision}`;
    let pending = this.loaded.get(key);
    if (!pending) {
      pending = (async () => {
        const mod = await this.remotePackages.load<ExecutorModule>(descriptor);
        const child = this.currentScope.createChild({ id: `executor-module:${descriptor.id}` });
        try {
          if (mod.setup) {
            child.setup(() => mod.setup!());
          }
          await child.ready();
          return child;
        } catch (error) {
          child.dispose();
          throw error;
        }
      })().catch((error) => {
        if (this.loaded.get(key) === pending) {
          this.loaded.delete(key);
        }
        throw error;
      });
      this.loaded.set(key, pending);
    }
    await pending;
  }
}

export function useExecutorModules(): void {
  const modules = inject(ExecutorModuleService);
  inject(RpcServerService).useHandlers(ExecutorModuleContract, {
    load: (descriptor) => modules.load(descriptor),
  });
}
