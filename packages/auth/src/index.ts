import { getCurrentScope, onScopeDispose } from "reactivity";

export interface AuthContext {
  readonly url?: string;
  readonly method?: string;
  readonly signal?: AbortSignal;
}

export interface AuthResult {
  readonly headers: Readonly<Record<string, string>>;
  readonly apiKey?: string;
  readonly identityKey?: string;
}

export abstract class AuthService {
  abstract authorize(ctx?: AuthContext): Promise<AuthResult> | AuthResult;
}

export class NoAuthService extends AuthService {
  override authorize(): AuthResult {
    return { headers: {} };
  }
}

export interface ApiKeyAuthOptions {
  readonly apiKey: string | ((ctx: AuthContext) => Promise<string | undefined> | string | undefined);
  readonly headerName?: string;
  readonly scheme?: string;
}

export class ApiKeyAuthService extends AuthService {
  readonly #lifetime = new AbortController();

  protected readonly options: ApiKeyAuthOptions;

  constructor(options: ApiKeyAuthOptions) {
    super();
    this.options = options;
    if (getCurrentScope()?.active) onScopeDispose(() => this.#lifetime.abort());
  }

  override async authorize(ctx: AuthContext = {}): Promise<AuthResult> {
    const signal = ctx.signal
      ? AbortSignal.any([ctx.signal, this.#lifetime.signal])
      : this.#lifetime.signal;
    signal.throwIfAborted();
    const { promise: aborted, reject } = Promise.withResolvers<never>();
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    let raw: string | undefined;
    try {
      raw = await Promise.race([
        Promise.resolve().then(() => {
          signal.throwIfAborted();
          return typeof this.options.apiKey === "function"
            ? this.options.apiKey({ ...ctx, signal })
            : this.options.apiKey;
        }),
        aborted,
      ]);
      signal.throwIfAborted();
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
    if (!raw) {
      return { headers: {} };
    }
    const headerName = this.options.headerName ?? "Authorization";
    const value =
      headerName.toLowerCase() === "authorization"
        ? `${this.options.scheme ?? "Bearer"} ${raw}`
        : raw;
    return {
      headers: { [headerName]: value },
      apiKey: raw,
      identityKey: `api-key:${headerName}:${raw}`,
    };
  }
}
