import { request, type FullConfig } from "@playwright/test";

export default async function setup(config: FullConfig) {
  process.env.HARNESS_PASSWORD ||= "workbench-test-password";
  const { baseURL, storageState } = config.projects[0]!.use;
  const client = await request.newContext({ baseURL });
  try {
    const response = await client.post("/api/auth/login", {
      headers: { Origin: new URL(baseURL!).origin },
      data: { password: process.env.HARNESS_PASSWORD || "workbench-test-password" },
    });
    if (!response.ok()) throw new Error(`Workbench login failed: ${response.status()}`);
    if (typeof storageState !== "string") throw new Error("Expected a storage state file");
    await client.storageState({ path: storageState });
  } finally {
    await client.dispose();
  }
}
