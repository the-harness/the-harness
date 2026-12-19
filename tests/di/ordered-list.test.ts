import { describe, expect, it } from "vite-plus/test";
import { shallowRef, watch } from "../../packages/di/node_modules/reactivity/dist/index.js";
import {
  OrderedList,
  OrderedMap,
  Scope,
  trackSetupDependency,
  useSetup,
} from "../../packages/di/src/index.ts";

describe("OrderedList", () => {
  it("keeps a re-run setup in its original position", () => {
    const list = new OrderedList<string>();
    const scope = Scope.createRoot();
    const rerun = shallowRef(0);
    let childRuns = 0;

    scope.setup(() => {
      list.add("first");
      useSetup(() => {
        trackSetupDependency(() => rerun.value);
        childRuns++;
        list.add("second");
      });
      list.add("third");
    });

    expect(list.values).toEqual(["first", "second", "third"]);
    rerun.value++;
    expect(childRuns).toBe(2);
    expect(list.values).toEqual(["first", "second", "third"]);
  });

  it("drops an entry when its registering scope disposes", () => {
    const list = new OrderedList<string>();
    const scope = Scope.createRoot();
    const rerun = shallowRef(0);
    let childRuns = 0;

    scope.setup(() => {
      list.add("first");
      useSetup(() => {
        trackSetupDependency(() => rerun.value);
        childRuns++;
        if (childRuns > 1) return;
        list.add("second");
      });
    });

    expect(list.values).toEqual(["first", "second"]);
    rerun.value++;
    expect(list.values).toEqual(["first"]);
  });

  it("appends entries registered outside a setup after setup-owned ones", () => {
    const list = new OrderedList<string>();
    const scope = Scope.createRoot();

    scope.setup(() => {
      list.add("from-setup");
    });
    scope.run(() => {
      list.add("outside");
    });

    expect(list.values).toEqual(["from-setup", "outside"]);
  });

  it("rejects registrations without an active scope", () => {
    expect(() => new OrderedList<string>().add("orphan")).toThrow(/active EffectScope/);
  });
});

describe("OrderedList storage", () => {
  it("returns the same array on every read so readers do not allocate", () => {
    const list = new OrderedList<string>();
    const scope = Scope.createRoot();
    scope.setup(() => list.add("only"));
    expect(list.values).toBe(list.values);
  });
});

describe("OrderedMap move", () => {
  it("never empties while a re-run entry moves", () => {
    const map = new OrderedMap<string, string>();
    const scope = Scope.createRoot();
    const rerun = shallowRef(0);
    let childRuns = 0;
    const sizes: number[] = [];

    scope.setup(() => {
      map.set("first", "a");
      useSetup(() => {
        trackSetupDependency(() => rerun.value);
        childRuns++;
        map.set("second", `b${childRuns}`);
      });
      map.set("third", "c");
    });

    watch(() => map.size, (size) => sizes.push(size), { flush: "sync" });
    rerun.value++;

    expect(childRuns).toBe(2);
    expect([...map.keys()]).toEqual(["first", "second", "third"]);
    expect(map.get("second")).toBe("b2");
    expect(sizes).not.toContain(0);
  });

  it("transfers entry ownership to the replacing scope when a key is overwritten", () => {
    const map = new OrderedMap<string, string>();
    const root = Scope.createRoot();
    const first = root.createChild();
    const second = root.createChild();

    first.run(() => map.set("shared", "v1"));
    second.run(() => map.set("shared", "v2"));
    first.dispose();

    expect(map.has("shared")).toBe(true);
    expect(map.get("shared")).toBe("v2");

    second.dispose();
    expect(map.has("shared")).toBe(false);
  });
});
