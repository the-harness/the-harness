import { randomBytes } from "node:crypto";
import type { Server as HttpServer } from "node:http";
import { networkInterfaces } from "node:os";
import type { HttpAccessControlOptions } from "@harness/http-access-control";
import { computed, shallowRef, type Ref } from "reactivity";

export interface WebAccessOptions {
  readonly origins: Readonly<Ref<readonly string[]>>;
  readonly password?: string;
  readonly token?: string;
}

export function resolveWebAccessOptions(options: WebAccessOptions): HttpAccessControlOptions {
  const password = options.password || options.token || randomBytes(32).toString("base64url");
  if (!options.password && !options.token) console.log(`Harness login password: ${password}`);
  const publicOrigin = process.env.HARNESS_ORIGIN;
  if (publicOrigin) {
    const url = new URL(publicOrigin);
    if (
      !/^https?:$/.test(url.protocol) ||
      url.username || url.password || url.search || url.hash || url.pathname !== "/"
    ) {
      throw new Error("HARNESS_ORIGIN must be an HTTP(S) origin without a path or credentials");
    }
  }

  return {
    origins: computed(() => [...options.origins.value, ...(publicOrigin ? [publicOrigin] : [])]),
    password,
    token: options.token,
  };
}

export function createServerOrigins(
  server: HttpServer | null,
  host?: string,
  protocol: "http:" | "https:" = "http:",
): Readonly<Ref<readonly string[]>> {
  const origins = shallowRef<readonly string[]>([]);
  const update = () => {
    const address = server?.address();
    if (!address || typeof address === "string") {
      origins.value = [];
      return;
    }
    const hosts = new Set(["localhost", "127.0.0.1", "::1"]);
    if (host && host !== "0.0.0.0" && host !== "::") hosts.add(host);
    if (address.address === "0.0.0.0" || address.address === "::") {
      for (const entry of Object.values(networkInterfaces()).flat()) {
        if (entry?.family === "IPv4") hosts.add(entry.address);
      }
    } else {
      hosts.add(address.address);
    }
    origins.value = [...hosts].map((name) => {
      const hostname = name.includes(":") && !name.startsWith("[") ? `[${name}]` : name;
      return new URL(`${protocol}//${hostname}:${address.port}`).origin;
    });
  };
  server?.on("listening", update);
  server?.on("close", () => {
    origins.value = [];
  });
  update();
  return computed(() => origins.value);
}
