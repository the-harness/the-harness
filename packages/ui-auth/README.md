# @harness/ui-auth

```ts
// @harness/ui-auth/login.html: login document; inline ./login.css at its matching CSS comment before serving.
// @harness/ui-auth/login.css: shared workbench-themed styles, requiring no Vite transforms.
// Mounts children only after authentication succeeds; status failures show the login form.
export const AuthGate: Component<{
  /** Base URL prefix for auth endpoints; defaults to `/api/auth`. */
  readonly baseUrl?: string;
}>;
```
