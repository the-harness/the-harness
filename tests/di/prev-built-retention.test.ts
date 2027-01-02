import v8 from "node:v8";
import vm from "node:vm";
import { describe, expect, it } from "vite-plus/test";
import { onScopeDispose } from "../../packages/di/node_modules/reactivity/dist/index.js";
import { createDescriptor, Scope } from "../../packages/di/src/index.ts";

v8.setFlagsFromString("--expose_gc");
const gc = vm.runInNewContext("gc") as () => void;

async function collectGarbage(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    gc();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

describe("@harness/di prevBuilt retention", () => {
  it("does not retain previous service generations when onScopeDispose aborts an AbortController", async () => {
    const capturedSignals: AbortSignal[] = [];

    // Keep onScopeDispose free of `this` so any retention of previous instances comes from
    // the DOMException stack frame capturing Scope._createNode's commit closure -> prevBuilt.
    function abortOnDispose(controller: AbortController): void {
      onScopeDispose(() => controller.abort());
    }

    class AbortableService {
      readonly generation: number;
      readonly payload = new Uint8Array(4096);

      constructor(generation: number) {
        this.generation = generation;
        const controller = new AbortController();
        abortOnDispose(controller);
        capturedSignals.push(controller.signal);
      }
    }

    const root = Scope.createRoot();
    try {
      const refs: Array<WeakRef<AbortableService>> = [];
      for (let gen = 0; gen <= 10; gen++) {
        root.provide(AbortableService, createDescriptor(AbortableService, gen));
        if (gen < 10) refs.push(new WeakRef(root.get(AbortableService)));
      }

      await collectGarbage();

      expect(capturedSignals.length).toBe(11);
      expect(refs.filter((ref) => ref.deref() !== undefined).length).toBe(0);
    } finally {
      root.dispose();
    }
  });
});
