import "vite-plus/register";
import { parseArgs } from "node:util";

// Vue HMR requires the development runtime even if the host sets NODE_ENV=production.
process.env.NODE_ENV = "development";

const { values } = parseArgs({
  options: {
    host: { type: "string", default: process.env.HOST ?? "127.0.0.1" },
    port: { type: "string", default: process.env.PORT ?? "2233" },
    "reset-token": { type: "boolean", default: false },
    strictPort: { type: "boolean", default: true },
  },
});
const { createWebServer } = await import("../server.ts");
const server = await createWebServer({ server: { host: values.host, port: Number(values.port) } });
try {
  if (values["reset-token"]) await server.accessToken.reset();
  await server.listen();
} catch (error) {
  await server.close();
  throw error;
}
console.log(`Harness listening on ${server.loginUrl.value}`);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void server.close().then(() => process.exit(0), () => process.exit(1));
  });
}
