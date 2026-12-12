```ts
type SecretStorageKey = Uint8Array | { readonly file: string }; // 32-byte key or key file read/created by the storage service.

class SecretStorageService {
  constructor(options: { readonly profileId: string; readonly key?: SecretStorageKey });
  keys(extensionId: string): string[]; // Lists keys for the current profile and extension.
  get(extensionId: string, key: string): string | undefined;
  store(
    extensionId: string,
    key: string,
    value: string,
    options?: { readonly keepExisting?: boolean },
  ): "changed" | "unchanged" | "conflict";
  delete(extensionId: string, key: string): boolean; // Reports whether a value was removed.
}
```
