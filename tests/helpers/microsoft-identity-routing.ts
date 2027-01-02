import { syncBuiltinESMExports } from "node:module";
import { Socket } from "node:net";

const endpointVariable = "HARNESS_TEST_MICROSOFT_IDP";

export function routeMicrosoftFixture(origin: string) {
  const previousOptions = process.env.NODE_OPTIONS;
  const previousEndpoint = process.env[endpointVariable];
  process.env[endpointVariable] = origin;
  process.env.NODE_OPTIONS = `${previousOptions ?? ""} --import=${import.meta.url}`.trim();
  return () => {
    if (previousOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previousOptions;
    if (previousEndpoint === undefined) delete process.env[endpointVariable];
    else process.env[endpointVariable] = previousEndpoint;
  };
}

const endpoint = process.env[endpointVariable];
if (endpoint && /(?:\/vscode-ext-host\/src\/worker\.ts|\/extension-host\.mjs)$/.test(process.argv[1] ?? "")) {
  const identity = new URL(endpoint);
  if (identity.protocol !== "http:" || identity.hostname !== "127.0.0.1" || !identity.port)
    throw new Error("Expected a dedicated loopback identity provider");

  const fetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== "https://login.microsoftonline.com" && url.origin !== identity.origin)
      throw new Error(`Unexpected identity fixture request to ${url.origin}`);
    return fetch(`${identity.origin}${url.pathname}${url.search}`, { ...init, redirect: "error" });
  };

  const connect = Socket.prototype.connect;
  Socket.prototype.connect = function (...args: Parameters<typeof connect>) {
    // Node normalizes TCP parameters into [options, callback] for HTTP clients.
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const host = typeof first === "object" && first !== null ? first.host : args[1];
    const port = typeof first === "object" && first !== null ? first.port : first;
    if (host !== identity.hostname || String(port) !== identity.port)
      throw new Error("Extension-host network is limited to the local identity fixture");
    return Reflect.apply(connect, this, args);
  };
  syncBuiltinESMExports();
}
