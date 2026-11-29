# @harness/ui-auth

```ts
// Mounts children only after authentication succeeds; status failures show the login form.
export const AuthGate: Component<{
  /** Base URL prefix for auth endpoints; defaults to `/api/auth`. */
  readonly baseUrl?: string;
}>;
```
