import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { inject } from "@harness/di";
import { SqliteService } from "@harness/sqlite";
import { shallowRef, type ShallowRef } from "reactivity";

export type AccessTokenServiceOptions =
  | { readonly token?: string }
  | { readonly source: AccessTokenService };

interface TokenState {
  readonly sqlite: SqliteService;
  readonly token: ShallowRef<string | undefined>;
  initializing?: Promise<void>;
}

export class AccessTokenService {
  readonly configuredToken: string | undefined;
  private readonly state: TokenState;

  constructor(options: AccessTokenServiceOptions = {}) {
    if ("source" in options) {
      this.state = options.source.state;
      this.configuredToken = options.source.configuredToken;
    } else {
      this.state = { sqlite: inject(SqliteService), token: shallowRef() };
      this.configuredToken = options.token || undefined;
    }
  }

  get token(): string {
    const persisted = this.state.token.value;
    if (!persisted) throw new Error("Access token is not initialized");
    return this.configuredToken ?? persisted;
  }

  initialize(): Promise<void> {
    return this.state.initializing ??= this.restore();
  }

  async refresh(): Promise<void> {
    await this.initialize();
    await this.state.sqlite.flush();
    this.readCommittedToken();
  }

  async verify(candidate: string): Promise<boolean> {
    await this.refresh();
    return timingSafeEqual(
      createHash("sha256").update(candidate).digest(),
      createHash("sha256").update(this.token).digest(),
    );
  }

  async reset(): Promise<void> {
    if (this.configuredToken) throw new Error("Change or unset HARNESS_TOKEN to reset a configured token");
    if (!this.state.token.value) throw new Error("Access token is not initialized");
    const token = randomBytes(32).toString("base64url");
    this.state.sqlite.write("UPDATE access_tokens SET token = ? WHERE id = 1", token);
    this.state.token.value = token;
    await this.state.sqlite.flush();
    await this.readCommittedToken();
  }

  private async restore(): Promise<void> {
    await this.state.sqlite.createTable("access_tokens", "id INTEGER PRIMARY KEY CHECK (id = 1), token TEXT NOT NULL");
    this.state.sqlite.write("INSERT OR IGNORE INTO access_tokens (id, token) VALUES (1, ?)",
      randomBytes(32).toString("base64url"),);
    await this.state.sqlite.flush();
    // Another process may have won initialization. Publish only the committed value.
    await this.readCommittedToken();
  }

  private async readCommittedToken(): Promise<void> {
    const row = (await this.state.sqlite.read<{ token: string }>("SELECT token FROM access_tokens WHERE id = 1"))[0];
    if (!row || !/^[\w-]{43}$/.test(row.token)) throw new Error("Invalid persisted access token");
    this.state.token.value = row.token;
  }
}
