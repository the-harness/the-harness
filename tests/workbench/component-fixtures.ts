import { test as base } from "@playwright/test";

export * from "@playwright/test";

const port = Number(
  process.env.HARNESS_COMPONENT_TEST_PORT ?? Number(process.env.HARNESS_TEST_PORT ?? 5173) + 100,
);
const componentServerUrl = process.env.HARNESS_COMPONENT_TEST_URL ?? `http://127.0.0.1:${port}`;

// Lightweight fixture backed by a single shared pure-Vite server (no backend, SQLite, auth, or ext-host).
export const test = base.extend({
  baseURL: async ({}, use) => {
    await use(componentServerUrl);
  },
});
