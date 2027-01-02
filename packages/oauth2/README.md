```ts
class OAuth2AuthService extends AuthService {
  readonly options: OAuth2AuthOptions;
  constructor(options: OAuth2AuthOptions);
  getToken(): OAuth2TokenSet | undefined; // Current read-only token snapshot
  setToken(token: OAuth2TokenSet | undefined): void; // Copy input and stop refreshing the previous token
  override authorize(ctx?: AuthContext): Promise<AuthResult>; // Resolve OAuth2 token and perform single-flight refresh when near expiry
}
```
