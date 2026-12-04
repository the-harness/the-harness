import { expect, it } from "vite-plus/test";
import { onScopeDispose } from "../../packages/di/node_modules/reactivity/dist/index.js";
import { createRootScope, inject, replaceService } from "../../packages/di/src/index.ts";

it("ends setup when cleanup retires its owning scope during a rerun", () => {
  class Settings {
    readonly version: string = "initial";
  }
  class UpdatedSettings extends Settings {
    override readonly version = "updated";
  }

  const root = createRootScope();
  const owner = root.createChild({ id: "owner" });
  const events: string[] = [];
  try {
    root.provide(Settings);
    owner.setup(() => {
      const { version } = inject(Settings);
      events.push(`setup:${version}`);
      onScopeDispose(() => {
        events.push(`cleanup:${version}`);
        owner.dispose();
      });
    });

    expect(replaceService(Settings, UpdatedSettings)).toBe(1);
    expect(root.get(Settings).version).toBe("updated");
    expect(owner.isDisposed).toBe(true);
    expect(root.children.has("owner")).toBe(false);

    expect(replaceService(UpdatedSettings, Settings)).toBe(1);
    expect(root.get(Settings).version).toBe("initial");
    expect(events).toEqual(["setup:initial", "cleanup:initial"]);
  } finally {
    root.dispose();
  }
});
