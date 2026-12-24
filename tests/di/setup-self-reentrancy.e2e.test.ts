import { expect, it } from "vite-plus/test";
import { shallowRef } from "../../packages/di/node_modules/reactivity/dist/index.js";
import {
  Scope,
  inject,
  trackSetupDependency,
  useServices,
} from "../../packages/di/src/index.ts";

class BaseService {
  readonly kind: string = "default";
}

class AltService extends BaseService {
  override readonly kind = "alt";
}

it("does not re-enter a running setup when useServices updates a slot it previously injected", () => {
  const scope = Scope.createRoot({ id: "setup-self-reentrancy" });
  const useAlt = shallowRef(false);
  const seen: string[] = [];
  let runs = 0;

  try {
    scope.setup(() => {
      runs++;
      if (runs > 10) throw new Error("setup re-entered in a loop");
      useServices([BaseService]);
      if (trackSetupDependency(() => useAlt.value)) {
        useServices([[BaseService, AltService]]);
      }
      seen.push(inject(BaseService).kind);
    });

    expect(scope.get(BaseService).kind).toBe("default");
    expect(seen).toEqual(["default"]);
    expect(runs).toBe(1);

    useAlt.value = true;
    expect(scope.get(BaseService).kind).toBe("alt");
    expect(seen).toEqual(["default", "alt"]);
    expect(runs).toBe(2);

    useAlt.value = false;
    expect(scope.get(BaseService).kind).toBe("default");
    expect(seen).toEqual(["default", "alt", "default"]);
    expect(runs).toBe(3);
  } finally {
    scope.dispose();
  }
});
