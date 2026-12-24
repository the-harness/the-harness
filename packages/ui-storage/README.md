```ts
// Extensible interface: subclass StorageSync to add sync or storage strategies
abstract class StorageSync {
  abstract connect<TValue>(context: StorageSyncContext<TValue>): Ref<TValue>;
  delete?(key: string, storage: UiStorageService): void;
  clearScope?(prefix: string, storage: UiStorageService): void;
}

class EphemeralSync extends StorageSync {} // In-memory only
class TabSync extends StorageSync {
  constructor(options?: WebStorageSyncOptions);
} // sessionStorage
class LocalSync extends StorageSync {
  constructor(options?: WebStorageSyncOptions);
} // localStorage (no cross-tab change listener)
class CrossTabSync extends StorageSync {
  constructor(options?: WebStorageSyncOptions);
} // localStorage (real-time cross-tab sync)
class TabWithSeedSync extends StorageSync {} // sessionStorage isolated per tab; seeds new tabs from localStorage without cross-tab listening

class UiStorageService {
  readonly prefix: string;
  readonly localStorage: StorageLike;
  readonly sessionStorage: StorageLike;
  constructor(options?: UiStorageServiceOptions);
  scope(...segments: string[]): UiStorageService; // Derive child-scope storage instance
  use<TFields extends StorageFields>(
    namespace: string,
    fields: TFields,
    sync?: StorageSync,
  ): StorageState<TFields>; // Declare reactive state group under namespace sharing a sync strategy (default LocalSync)
  delete(namespace: string): void;
  clear(): void;
}
```
