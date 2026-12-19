import { CancellationTokenSource, Disposable, EventEmitter, type Uri } from "./types.ts";

interface TestItem {
  readonly id: string;
  readonly uri?: Uri;
  readonly children: TestItemCollection;
  readonly parent?: TestItem;
  tags: readonly unknown[];
  canResolveChildren: boolean;
  busy: boolean;
  label: string;
  description?: string;
  sortText?: string;
  range?: unknown;
  error?: unknown;
}

interface TestItemCollection extends Iterable<[string, TestItem]> {
  readonly size: number;
  replace(items: readonly TestItem[]): void;
  forEach(callback: (item: TestItem, collection: TestItemCollection) => unknown, thisArg?: unknown): void;
  add(item: TestItem): void;
  delete(itemId: string): void;
  get(itemId: string): TestItem | undefined;
}

function createTestItemCollection(parent?: TestItem): TestItemCollection {
  const map = new Map<string, TestItem>();
  const collection: TestItemCollection = {
    get size() {
      return map.size;
    },
    replace(items) {
      map.clear();
      for (const item of items) collection.add(item);
    },
    forEach(callback, thisArg) {
      for (const item of map.values()) callback.call(thisArg, item, collection);
    },
    add(item) {
      if (parent) Object.defineProperty(item, "parent", { value: parent, configurable: true });
      map.set(item.id, item);
    },
    delete(itemId) {
      map.delete(itemId);
    },
    get(itemId) {
      return map.get(itemId);
    },
    [Symbol.iterator]() {
      return map.entries();
    },
  };
  return collection;
}

export function createTestsNamespace() {
  return {
    createTestController(id: string, label: string) {
      const items = createTestItemCollection();
      const disposables: Disposable[] = [];
      let currentLabel = label;
      let refreshHandler: ((token: unknown) => unknown) | undefined;
      let resolveHandler: ((item: TestItem | undefined) => unknown) | undefined;
      return {
        id,
        get label() {
          return currentLabel;
        },
        set label(value: string) {
          currentLabel = value;
        },
        items,
        get refreshHandler() {
          return refreshHandler;
        },
        set refreshHandler(value) {
          refreshHandler = value;
        },
        get resolveHandler() {
          return resolveHandler;
        },
        set resolveHandler(value) {
          resolveHandler = value;
        },
        createRunProfile(
          profileLabel: string,
          kind: number,
          runHandler: (request: unknown, token: unknown) => unknown,
          isDefault = false,
          tag?: unknown,
          supportsContinuousRun = false,
        ) {
          const profile = {
            label: profileLabel,
            kind,
            isDefault,
            tag,
            supportsContinuousRun,
            runHandler,
            configureHandler: undefined as (() => unknown) | undefined,
            loadDetailedCoverage: undefined as ((...args: unknown[]) => unknown) | undefined,
            dispose() {},
          };
          disposables.push(profile);
          return profile;
        },
        createTestRun(request: unknown, name?: string, persist = true) {
          const tokenSource = new CancellationTokenSource();
          const disposed = new EventEmitter<void>();
          return {
            name,
            token: tokenSource.token,
            isPersisted: persist,
            request,
            enqueued() {},
            started() {},
            skipped() {},
            failed() {},
            errored() {},
            passed() {},
            appendOutput() {},
            addCoverage() {},
            end() {
              tokenSource.dispose();
              disposed.fire();
              disposed.dispose();
            },
            onDidDispose: disposed.event,
          };
        },
        createTestItem(itemId: string, itemLabel: string, uri?: Uri): TestItem {
          const item = {
            id: itemId,
            uri,
            label: itemLabel,
            tags: [] as readonly unknown[],
            canResolveChildren: false,
            busy: false,
            description: undefined,
            sortText: undefined,
            range: undefined,
            error: undefined,
          } as TestItem;
          Object.defineProperty(item, "children", { value: createTestItemCollection(item) });
          return item;
        },
        invalidateTestResults() {},
        dispose() {
          for (const disposable of disposables.splice(0)) disposable.dispose();
        },
      };
    },
  };
}
