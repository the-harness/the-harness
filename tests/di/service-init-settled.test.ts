import { expect, it } from "vite-plus/test";
import {
  Scope,
  inject,
  onServiceInit,
  replaceService,
  trackSetupDependency,
} from "../../packages/di/src/index.ts";
import { shallowRef } from "reactivity";

it("does not run dependent setups when a service onServiceInit rejects, and runs after replacement succeeds", async () => {
  class BaseService {
    readyFlag = false;

    constructor() {
      onServiceInit(async () => {
        await this.initialize();
      });
    }

    protected async initialize(): Promise<void> {
      throw new Error("init failed");
    }
  }
  class HealthyService extends BaseService {
    protected override async initialize(): Promise<void> {
      this.readyFlag = true;
    }
  }

  const root = Scope.createRoot({ id: "settled-reject" });
  const runs: boolean[] = [];
  try {
    root.provide(BaseService);
    root.setup(() => {
      runs.push(inject(BaseService).readyFlag);
    });
    expect(runs).toEqual([]);
    await expect(root.ready()).rejects.toThrow("init failed");
    await Promise.resolve();
    await Promise.resolve();
    expect(runs).toEqual([]);

    root.provide(BaseService, HealthyService);
    await root.ready();
    expect(runs).toEqual([true]);
  } finally {
    root.dispose();
  }
});

it("does not mark a service settled if its scope stops before onServiceInit runs", async () => {
  let releaseDep!: () => void;
  const depGate = new Promise<void>((resolve) => {
    releaseDep = resolve;
  });
  class SlowDep {
    constructor() {
      onServiceInit(() => depGate);
    }
  }
  class Target {
    readonly dep = inject(SlowDep);
    initialized = false;

    constructor() {
      onServiceInit(async () => {
        this.initialized = true;
      });
    }
  }
  class ReplacementTarget extends Target {}

  const root = Scope.createRoot({ id: "stopped-before-init" });
  const runs: boolean[] = [];
  try {
    root.provideAll([SlowDep, Target]);
    root.setup(() => {
      runs.push(inject(Target).initialized);
    });
    expect(runs).toEqual([]);

    replaceService(Target, ReplacementTarget);
    releaseDep();
    await root.ready();
    expect(runs).toEqual([true]);
  } finally {
    root.dispose();
  }
});

it("clears stale setup record.ready when a setup re-runs and waits on SETUP_NOT_READY", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  class DepA {
    constructor() {
      onServiceInit(() => gate);
    }
  }
  const toggle = shallowRef(true);
  const root = Scope.createRoot({ id: "stale-setup-ready" });
  try {
    root.provide(DepA);
    root.setup(() => {
      if (trackSetupDependency(() => toggle.value)) {
        onServiceInit(async () => {
          throw new Error("stale setup init");
        });
        return;
      }
      inject(DepA);
    });
    await expect(root.ready()).rejects.toThrow("stale setup init");
    toggle.value = false;
    release();
    await expect(root.ready()).resolves.toBeUndefined();
  } finally {
    root.dispose();
  }
});
