import { expect, it } from "vite-plus/test";
import {
  createRootScope,
  inject,
  InstantiationService,
  replaceService,
} from "../../packages/di/src/index.ts";

it("rejects a retired service's factory after hot replacement", () => {
  class Helper {}
  class Owner {
    readonly factory = inject(InstantiationService);

    createHelper(): Helper {
      return this.factory.createInstance(Helper);
    }
  }
  class Replacement extends Owner {}

  const root = createRootScope({ id: "app" });
  try {
    root.provide(Owner);
    const previous = root.get(Owner);
    expect(previous.createHelper()).toBeInstanceOf(Helper);

    expect(replaceService(Owner, Replacement)).toBe(1);
    const current = root.get(Owner);
    expect(current).toBeInstanceOf(Replacement);
    expect(current.createHelper()).toBeInstanceOf(Helper);
    expect(() => previous.createHelper()).toThrow(
      "cannot create an instance for a disposed service in scope 'app'",
    );
  } finally {
    root.dispose();
  }
});

it("rejects a captured scope factory as soon as the scope starts disposing", () => {
  class Helper {}

  const root = createRootScope({ id: "app" });
  try {
    const factory = root.get(InstantiationService);
    expect(root.createInstance(Helper)).toBeInstanceOf(Helper);
    expect(factory.createInstance(Helper)).toBeInstanceOf(Helper);

    const create = () => factory.createInstance(Helper);
    const child = root.createChild();
    child.onDispose(() => expect(create).toThrow("scope 'app' has been disposed"));

    root.dispose();
    expect(create).toThrow("scope 'app' has been disposed");
  } finally {
    root.dispose();
  }
});
