import { expect, it } from "vite-plus/test";
import { onScopeDispose, shallowRef } from "../../packages/di/node_modules/reactivity/dist/index.js";
import { createRootScope, trackSetupDependency } from "../../packages/di/src/index.ts";

it("restores the prior registrations after construction and rollback cleanups throw", () => {
  const failure = new Error("construction failed");
  const cleaned: string[] = [];
  let starts = 0;
  class Healthy {
    constructor() {
      starts++;
      onScopeDispose(() => cleaned.push("healthy"));
    }
  }
  class ThrowsOnCleanup {
    constructor() {
      onScopeDispose(() => {
        cleaned.push("throwing");
        throw new Error("rollback cleanup failed");
      });
    }
  }
  class Broken {
    constructor() {
      onScopeDispose(() => {
        cleaned.push("broken");
        throw new Error("failed construction cleanup");
      });
      throw failure;
    }
  }
  const root = createRootScope();
  try {
    expect(() => root.provideAll([Healthy, ThrowsOnCleanup, Broken])).toThrow(failure);
    expect(cleaned.toSorted()).toEqual(["broken", "healthy", "throwing"]);
    for (const id of [Healthy, ThrowsOnCleanup, Broken]) {
      expect(() => root.get(id)).toThrow("unknown service");
    }
    root.provide(Healthy);
    expect(root.get(Healthy)).toBeInstanceOf(Healthy);
    expect(starts).toBe(2);
  } finally {
    root.dispose();
  }
});

it("resumes every paused setup when a watcher throws during registration rollback", () => {
  const revision = shallowRef(0);
  const seen: number[] = [];
  const failure = new Error("registration failed");
  class Broken {
    constructor() {
      revision.value++;
      throw failure;
    }
  }
  const root = createRootScope();
  try {
    root.setup(() => {
      if (trackSetupDependency(() => revision.value) === 1) throw new Error("watcher failed to resume");
    });
    root.setup(() => {
      seen.push(trackSetupDependency(() => revision.value));
    });
    expect(() => root.provide(Broken)).toThrow(failure);
    expect(seen).toEqual([0, 1]);
    revision.value = 2;
    expect(seen).toEqual([0, 1, 2]);
  } finally {
    root.dispose();
  }
});

it("stops a failed first setup even when its cleanup throws", () => {
  class Partial {}
  const root = createRootScope();
  const revision = shallowRef(0);
  const seen: number[] = [];
  const failure = new Error("setup failed");
  try {
    expect(() =>
      root.setup(() => {
        seen.push(trackSetupDependency(() => revision.value));
        root.provide(Partial);
        onScopeDispose(() => {
          throw new Error("failed setup cleanup");
        });
        throw failure;
      }),
    ).toThrow(failure);
    revision.value++;
    expect(seen).toEqual([0]);
    expect(() => root.get(Partial)).toThrow("unknown service");
    root.provide(Partial);
    expect(root.get(Partial)).toBeInstanceOf(Partial);
  } finally {
    root.dispose();
  }
});
