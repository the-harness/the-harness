```ts
type BrowserKind = "chrome" | "edge" | "firefox";

interface ChromeProfileInfo {
  readonly id: string;
  readonly name: string;
  readonly dir: string;
  readonly browser?: BrowserKind;
  readonly gaiaName?: string | null;
  readonly userName?: string | null;
  readonly hasCookies: boolean;
  readonly hasPasswords: boolean;
}

interface ChromeSiteSummary {
  readonly domain: string;
  readonly cookieCount: number;
  readonly loginCount: number;
  readonly usernames: readonly string[];
}

interface CredentialSummary {
  readonly id: string;
  readonly origin: string;
  readonly hostname: string;
  readonly username: string;
}

interface CredentialSecret extends CredentialSummary {
  readonly password: string;
}

interface SaveCredentialInput {
  readonly origin: string;
  readonly username: string;
  readonly password: string;
}

interface ChromeImportOptions {
  readonly profileDir: string;
  readonly password?: string; // Optional explicit password for testing; defaults to macOS Keychain at interactive runtime
  readonly domains?: readonly string[];
  readonly importCookies?: boolean;
  readonly importPasswords?: boolean;
}

interface ChromeImportResult {
  readonly cookiesImported: number;
  readonly passwordsImported: number;
}

interface DetectedLoginForm {
  readonly formIndex: number;
  readonly hasUsername: boolean;
  readonly hasPassword: boolean;
  readonly usernameName: string | null;
  readonly usernameAutocomplete: string | null;
  readonly passwordName: string | null;
  readonly action: string | null;
  readonly rect: { readonly top: number; readonly left: number; readonly width: number; readonly height: number };
}

interface FillLoginFormParams {
  readonly username?: string;
  readonly password?: string;
  readonly formIndex?: number;
  readonly blur?: boolean;
}

interface FillLoginFormResult {
  readonly filled: boolean;
  readonly usernameFilled: boolean;
  readonly passwordFilled: boolean;
}

class BrowserAuthService {
  listChromeProfiles(baseDir?: string): readonly ChromeProfileInfo[];
  listChromeSites(profileDir: string): readonly ChromeSiteSummary[]; // Lists sites with cookie/login counts without Keychain prompt
  importFromChrome(options: ChromeImportOptions): Promise<ChromeImportResult>; // Imports cookies into BrowserCookieService and passwords into encrypted SQLite vault
  listCredentials(origin?: string): readonly CredentialSummary[]; // Safe summaries without passwords; filters by exact origin (scheme, hostname, and port) when origin is provided
  getCredential(id: string, expectedOrigin?: string): CredentialSecret | null; // Host-only lookup; when expectedOrigin is provided, returns null if empty/invalid or not matching exact origin
  saveCredential(entry: SaveCredentialInput): CredentialSummary;
  deleteCredential(id?: string): void; // Deletes one credential by id, or clears entire vault when id is omitted
}

// ./contract
const BrowserAuthRpcContract: RpcContract<...>;

// ./setups
const useBrowserAuthRpcHandlers: () => void; // Registers BrowserAuthRpcContract handlers on RpcServerService

// ./ui
const AutofillBar: DefineComponent<{ readonly credentials: readonly CredentialSummary[]; readonly loading?: boolean }>;

class BrowserAutofillService { // Browser-session-scoped DI service injecting BrowserSession
  detectLoginForms(): Promise<readonly DetectedLoginForm[]>;
  fillLoginForm(params: FillLoginFormParams): Promise<FillLoginFormResult>;
}

// ./workbench
const useBrowserAuthWorkbench: () => void; // Contributes Browser Accounts settings page (Chrome Import + Saved Logins), toolbar button, AutofillBar banner, and browser.importChrome command
```
