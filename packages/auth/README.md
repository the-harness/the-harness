```ts
abstract class AuthService {
  abstract authorize(ctx?: AuthContext): Promise<AuthResult> | AuthResult;
}

class NoAuthService extends AuthService {
  override authorize(): AuthResult;
}

interface ApiKeyAuthOptions {
  readonly apiKey: string | ((ctx: AuthContext) => Promise<string | undefined> | string | undefined);
  readonly headerName?: string;
  readonly scheme?: string;
}

class ApiKeyAuthService extends AuthService {
  constructor(options: ApiKeyAuthOptions);
  override authorize(ctx?: AuthContext): Promise<AuthResult>;
}
```
