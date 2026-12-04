import { expect, it } from "vite-plus/test";
import { shallowRef, watchSyncEffect } from "../../packages/di/node_modules/reactivity/dist/index.js";
import {
  createDescriptor,
  createRootScope,
  inject,
  replaceService,
  trackSetupDependency,
} from "../../packages/di/src/index.ts";

it("keeps a service re-provided by an observer while the previous registration is removed", () => {
  abstract class Backend {
    abstract readonly name: string;
  }

  class Fallback extends Backend {
    readonly name = "fallback";
  }

  class Local extends Backend {
    readonly name: string;

    constructor(name: string) {
      super();
      this.name = name;
    }
  }

  class HotReplacement extends Local {}

  const root = createRootScope();
  try {
    root.provide(Backend, Fallback);
    const child = root.createChild();
    child.provide(Backend, createDescriptor(Local, "previous"));
    const enabled = shallowRef(true);
    const observed: string[] = [];
    child.setup(() => {
      const backend = inject(Backend);
      observed.push(backend.name);
      if (trackSetupDependency(() => enabled.value) && backend.name !== "previous") {
        child.provide(Backend, createDescriptor(Local, "replacement"));
      }
    });

    child.unprovide(Backend);

    expect(observed).toContain("fallback");
    expect(child.get(Backend).name).toBe("replacement");
    expect(replaceService(Local, HotReplacement)).toBe(1);
    expect(child.get(Backend)).toBeInstanceOf(HotReplacement);
    expect(child.get(Backend).name).toBe("replacement");
    enabled.value = false;
    expect(child.get(Backend)).toBe(root.get(Backend));
    expect(replaceService(HotReplacement, Local)).toBe(0);
  } finally {
    root.dispose();
  }
});

it("restores the old owner and class index when a reentrant removal rolls back", () => {
  abstract class Backend {}
  class Fallback extends Backend {}
  class Local extends Backend {}
  class Transient extends Backend {}
  const root = createRootScope();
  const child = root.createChild();
  const enabled = shallowRef(true);
  let reinstall = true;
  try {
    root.provide(Backend, Fallback);
    child.setup(() => {
      if (trackSetupDependency(() => enabled.value)) child.provide(Backend, Local);
    });
    const previous = child.get(Backend);
    child.run(() => {
      watchSyncEffect(() => {
        if (child.get(Backend) instanceof Fallback && reinstall) {
          reinstall = false;
          child.provide(Backend, Transient);
        }
      });
    });

    let duringRemoval: Backend | undefined;
    class Broken {
      constructor() {
        child.unprovide(Backend);
        duringRemoval = child.get(Backend);
        throw new Error("reject this transaction");
      }
    }
    expect(() => child.provide(Broken)).toThrow("reject this transaction");
    expect(duringRemoval).toBeInstanceOf(Transient);
    expect(child.get(Backend)).toBe(previous);
    expect(replaceService(Transient, class extends Transient {})).toBe(0);
    expect(replaceService(Local, class extends Local {})).toBe(1);
    enabled.value = false;
    expect(child.get(Backend)).toBe(root.get(Backend));
  } finally {
    root.dispose();
  }
});
