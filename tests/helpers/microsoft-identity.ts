import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { routeMicrosoftFixture } from "./microsoft-identity-routing.ts";

const clientId = "aebc6443-996d-45c2-90f0-388ff96faa56";
const accountLabel = "microsoft-user@example.test";
const authority = "https://login.microsoftonline.com";
const deviceGrant = "device_code";
const allowedScopes = new Set(["user.read", "openid", "email", "profile", "offline_access"]);
const lifetime = 300;

interface RequestRecord {
  method: string;
  path: string;
  grant?: string;
  status?: number;
  error?: string;
}

interface DeviceAuthorization {
  code: string;
  expiresAt: number;
  scope: string;
  state: "pending" | "approved" | "denied" | "consumed";
}

const verificationForm = `<!doctype html><html lang="en"><title>Local Microsoft sign-in</title>
<form method="post" action="/verify">
  <label>Device code <input name="code" required></label>
  <button type="submit" name="decision" value="approve">Approve</button>
  <button type="submit" name="decision" value="deny">Deny</button>
</form></html>`;

export async function startMicrosoftIdentityFixture({
  now = Date.now,
  accessTokenLifetimeSeconds = () => 3600,
} = {}) {
  const requests: RequestRecord[] = [];
  const devices = new Map<string, DeviceAuthorization>();
  const refreshTokens = new Map<string, string>();
  const tenant = randomUUID();
  const subject = randomUUID();
  const signingKey = randomBytes(32);

  function issueTokens(scope: string) {
    const timestamp = Math.floor(now() / 1000);
    const content = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const claims = {
      aud: clientId,
      iss: `${authority}/${tenant}/v2.0`,
      sub: subject,
      oid: subject,
      tid: tenant,
      preferred_username: accountLabel,
      name: "Microsoft fixture account",
      iat: timestamp,
      exp: timestamp + 3600,
      ver: "2.0",
    };
    const signed = `${content({ typ: "JWT", alg: "HS256" })}.${content(claims)}`;
    const refreshToken = randomUUID();
    refreshTokens.set(refreshToken, scope);
    const expiresIn = accessTokenLifetimeSeconds();
    return {
      token_type: "Bearer",
      access_token: randomUUID(),
      refresh_token: refreshToken,
      id_token: `${signed}.${createHmac("sha256", signingKey).update(signed).digest("base64url")}`,
      client_info: content({ uid: subject, utid: tenant }),
      scope,
      expires_in: expiresIn,
      ext_expires_in: expiresIn,
    };
  }

  function send(res: ServerResponse, record: RequestRecord, status: number, body: string | object) {
    record.status = status;
    if (typeof body === "object" && "error" in body) record.error = String(body.error);
    const html = typeof body === "string";
    res.writeHead(status, { "content-type": html ? "text/html; charset=utf-8" : "application/json", "cache-control": "no-store" });
    res.end(html ? body : JSON.stringify(body));
  }

  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", origin).pathname;
    const record: RequestRecord = { method: req.method ?? "", path };
    requests.push(record);
    const reply = (status: number, body: string | object) => send(res, record, status, body);
    const fail = (error: string) => reply(400, { error, error_description: error });
    if (req.method === "GET") {
      if (path === "/verify") return reply(200, verificationForm);
      if (path === "/common/discovery/instance") {
        return reply(200, {
          tenant_discovery_endpoint: `${authority}/organizations/v2.0/.well-known/openid-configuration`,
          metadata: [{ preferred_network: "login.microsoftonline.com", preferred_cache: "login.windows.net", aliases: ["login.microsoftonline.com", "login.windows.net"] }],
        });
      }
      if (path === "/organizations/v2.0/.well-known/openid-configuration") {
        const base = `${authority}/{tenantid}`;
        return reply(200, {
          issuer: `${base}/v2.0`,
          token_endpoint: `${base}/oauth2/v2.0/token`,
          authorization_endpoint: `${base}/oauth2/v2.0/authorize`,
          end_session_endpoint: `${base}/oauth2/v2.0/logout`,
          jwks_uri: `${base}/discovery/v2.0/keys`,
        });
      }
    }
    if (req.method !== "POST") return reply(404, { error: "not_found" });
    if (req.headers["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded")
      return reply(415, { error: "unsupported_media_type" });
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const form = new URLSearchParams(Buffer.concat(chunks).toString());

    if (path === "/verify") {
      const code = form.get("code")?.trim().toUpperCase();
      const device = [...devices.values()].find(candidate => candidate.code === code);
      if (!device || device.expiresAt <= now() || device.state !== "pending")
        return reply(400, "Invalid or expired device code");
      const decision = form.get("decision");
      if (decision !== "approve" && decision !== "deny") return fail("invalid_request");
      device.state = decision === "approve" ? "approved" : "denied";
      return reply(200, decision === "approve" ? "Approved" : "Denied");
    }
    const base = "/organizations/oauth2/v2.0";
    if (path !== `${base}/devicecode` && path !== `${base}/token`) return reply(404, { error: "not_found" });
    if (form.get("client_id") !== clientId) return fail("invalid_client");
    const scope = form.get("scope")?.trim() ?? "";
    const scopes = scope.toLowerCase().split(/\s+/);
    if (path === `${base}/devicecode`) {
      if (!scopes.includes("user.read") || scopes.some(value => !allowedScopes.has(value))) return fail("invalid_scope");
      const identifier = randomUUID();
      const raw = randomBytes(4).toString("hex").toUpperCase();
      const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
      devices.set(identifier, { code, expiresAt: now() + lifetime * 1000, scope, state: "pending" });
      return reply(200, {
        device_code: identifier,
        user_code: code,
        verification_uri: `${origin}/verify`,
        expires_in: lifetime,
        interval: 1,
        message: "Open the local verification page to approve the device code.",
      });
    }
    record.grant = form.get("grant_type") ?? "";
    if (record.grant === "refresh_token") {
      const token = form.get("refresh_token") ?? "";
      const granted = refreshTokens.get(token);
      if (!granted) return fail("invalid_grant");
      if (scope && scopes.some(value => !granted.toLowerCase().split(/\s+/).includes(value))) return fail("invalid_scope");
      refreshTokens.delete(token);
      return reply(200, issueTokens(scope || granted));
    }
    if (record.grant !== deviceGrant) return fail("unsupported_grant_type");
    const device = devices.get(form.get("device_code") ?? "");
    if (!device || device.state === "consumed") return fail("invalid_grant");
    if (scope && scopes.some(value => !device.scope.toLowerCase().split(/\s+/).includes(value))) return fail("invalid_scope");
    if (device.expiresAt <= now()) return fail("expired_token");
    if (device.state === "denied") return fail("authorization_declined");
    if (device.state === "pending") return fail("authorization_pending");
    device.state = "consumed";
    return reply(200, issueTokens(device.scope));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const restore = routeMicrosoftFixture(origin);
  return {
    origin, requests, accountLabel,
    async close() {
      restore();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}
