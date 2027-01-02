```ts
// @harness/ui-auth/login.html: login document; inline ./login.css via formatLoginHtml before serving
// @harness/ui-auth/login.css: shared workbench-themed styles requiring no Vite transforms
export const AuthGate: Component<{
  readonly baseUrl?: string; // Base URL prefix for auth endpoints; defaults to "/api/auth"
}>; // Mounts children only after authentication succeeds; status failures show the login form

// @harness/ui-auth/login
export function formatLoginHtml(document: string, styles: string): string; // Inlines login.css into login.html at its matching CSS comment
```
