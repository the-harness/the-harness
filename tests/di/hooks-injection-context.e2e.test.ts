import { expect, it } from "vite-plus/test";
import { shallowRef } from "../../packages/di/node_modules/reactivity/dist/index.js";
import {
  Scope,
  inject,
  optionalInject,
  trackSetupDependency,
  useServices,
  useSetup,
} from "../../packages/di/src/index.ts";
import { HookSlot } from "../../packages/hooks/src/index.ts";

class BaseService {
  readonly kind: string = "default";
}

class AltService extends BaseService {
  override readonly kind = "alt";
}

it("forbids direct inject/optionalInject inside HookSlot.use callbacks", () => {
  const scope = Scope.createRoot({ id: "hooks-forbid-inject" });
  const hook = new HookSlot<void>();

  try {
    scope.provide(BaseService);
    scope.run(() => {
      hook.use((_, next) => {
        expect(() => inject(BaseService)).toThrow("can only be called synchronously inside");
        expect(() => optionalInject(BaseService)).toThrow("can only be called synchronously inside");
        next();
      });
    });

    scope.setup(() => {
      hook.run(undefined);
    });
  } finally {
    scope.dispose();
  }
});

it("isolates dependencies when HookSlot.use callbacks use useSetup", () => {
  const scope = Scope.createRoot({ id: "hooks-isolated-setup" });
  const hook = new HookSlot<void>();
  const useAlt = shallowRef(false);
  const seen: string[] = [];
  let outerRuns = 0;

  try {
    scope.run(() => {
      hook.use((_, next) => {
        useSetup(() => {
          useServices([BaseService]);
          if (trackSetupDependency(() => useAlt.value)) {
            useServices([[BaseService, AltService]]);
          }
        });
        next();
      });
      hook.use((_, next) => {
        useSetup(() => {
          seen.push(inject(BaseService).kind);
        });
        next();
      });
    });

    scope.setup(() => {
      outerRuns++;
      hook.run(undefined);
    });

    expect(seen).toEqual(["default"]);
    expect(outerRuns).toBe(1);

    useAlt.value = true;
    expect(seen).toEqual(["default", "alt"]);
    expect(outerRuns).toBe(1);

    useAlt.value = false;
    expect(seen).toEqual(["default", "alt", "default"]);
    expect(outerRuns).toBe(1);
  } finally {
    scope.dispose();
  }
});
