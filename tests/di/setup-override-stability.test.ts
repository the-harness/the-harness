import { describe, expect, it } from "vite-plus/test";
import { shallowRef } from "../../packages/di/node_modules/reactivity/dist/index.js";
import {
  createDescriptor,
  defineSetup,
  inject,
  onServiceInit,
  Scope,
  trackSetupDependency,
  useServices,
} from "../../packages/di/src/index.ts";

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("the first provide of an id in a setup run wins", () => {
  // A preset picks an implementation before super.setup() provides the default; an outer inject
  // of a service with an async init re-runs the setup once that init settles.
  it("keeps an implementation chosen before the default across re-runs", async () => {
    let loops = 0;
    class Input {}
    class CompactingInput extends Input {}
    class Loop {
      readonly input = inject(Input);
      constructor() {
        if (++loops > 20) throw new Error("setup keeps rebuilding Loop");
      }
    }
    class Tools {
      readonly loop = inject(Loop);
      constructor() {
        onServiceInit(async () => {});
      }
    }
    const root = Scope.createRoot();
    try {
      root.setup(() => {
        useServices([[Input, createDescriptor(CompactingInput)]]);
        useServices([Input, Loop, Tools]);
        inject(Tools);
      });
      await root.ready();
      await settle();
      expect(root.get(Loop).input).toBeInstanceOf(CompactingInput);
      expect(loops).toBeLessThanOrEqual(2);
    } finally {
      root.dispose();
    }
  });

  it("falls back to the later default when a re-run drops the earlier choice", async () => {
    const override = shallowRef(true);
    class Input {}
    class CompactingInput extends Input {}
    class Loop {
      readonly input = inject(Input);
    }
    let seen: Loop | undefined;
    const root = Scope.createRoot();
    try {
      root.setup(() => {
        if (trackSetupDependency(() => override.value)) {
          useServices([[Input, createDescriptor(CompactingInput)]]);
        }
        useServices([Input, Loop]);
        seen = inject(Loop);
      });
      await root.ready();
      expect(seen!.input).toBeInstanceOf(CompactingInput);
      override.value = false;
      await root.ready();
      expect(root.get(Loop).input.constructor).toBe(Input);
      expect(seen).toBe(root.get(Loop));
      override.value = true;
      await root.ready();
      expect(root.get(Loop).input).toBeInstanceOf(CompactingInput);
      expect(seen).toBe(root.get(Loop));
    } finally {
      root.dispose();
    }
  });

  it("keeps the previous services when a re-run stops before settling", async () => {
    const variant = shallowRef(0);
    let inits = 0;
    class Input {}
    class CompactingInput extends Input {}
    class Slow {
      constructor() {
        onServiceInit(async () => {
          inits++;
          await new Promise((resolve) => setTimeout(resolve, 5));
        });
      }
    }
    class Loop {
      readonly input = inject(Input);
    }
    const root = Scope.createRoot();
    try {
      root.setup(() => {
        useServices([[Input, createDescriptor(CompactingInput)]]);
        useServices([Input, Loop, Slow]);
        trackSetupDependency(() => variant.value);
        inject(Slow);
      });
      await root.ready();
      const loop = root.get(Loop);
      variant.value = 1;
      await root.ready();
      expect(root.get(Loop)).toBe(loop);
      expect(loop.input).toBeInstanceOf(CompactingInput);
      expect(inits).toBe(1);
    } finally {
      root.dispose();
    }
  });
});

describe("the first provide wins across nested setups of one host", () => {
  it("keeps an outer choice made before a nested setup provides its default", async () => {
    class Input {}
    class CompactingInput extends Input {}
    const useInputDefault = defineSetup(() => useServices([Input]));
    const root = Scope.createRoot();
    try {
      root.setup(() => {
        useServices([[Input, createDescriptor(CompactingInput)]]);
        useInputDefault();
      });
      await root.ready();
      expect(root.get(Input)).toBeInstanceOf(CompactingInput);
    } finally {
      root.dispose();
    }
  });

  it("keeps a nested setup's service when the outer setup provides the same id later", async () => {
    class Input {}
    class CompactingInput extends Input {}
    const useCompacting = defineSetup(() => useServices([[Input, createDescriptor(CompactingInput)]]));
    const root = Scope.createRoot();
    try {
      root.setup(() => {
        useCompacting();
        useServices([Input]);
      });
      await root.ready();
      expect(root.get(Input)).toBeInstanceOf(CompactingInput);
    } finally {
      root.dispose();
    }
  });

  it("does not rebuild dependents when a nested default follows an outer choice on re-run", async () => {
    let loops = 0;
    class Input {}
    class CompactingInput extends Input {}
    class Loop {
      readonly input = inject(Input);
      constructor() {
        if (++loops > 20) throw new Error("setup keeps rebuilding Loop");
      }
    }
    class Tools {
      readonly loop = inject(Loop);
      constructor() {
        onServiceInit(async () => {});
      }
    }
    const useBase = defineSetup(() => useServices([Input, Loop, Tools]));
    const root = Scope.createRoot();
    try {
      root.setup(() => {
        useServices([[Input, createDescriptor(CompactingInput)]]);
        useBase();
        inject(Tools);
      });
      await root.ready();
      await settle();
      expect(root.get(Loop).input).toBeInstanceOf(CompactingInput);
      expect(loops).toBeLessThanOrEqual(2);
    } finally {
      root.dispose();
    }
  });
});
