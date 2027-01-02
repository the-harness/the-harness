import { expect, test } from "./component-fixtures.ts";

test("ModelProvidersPanel shows From Host section with Remote/Proxy toggle and ModelPicker shows friendly host label", async ({
  page,
}) => {
  page.on("pageerror", (err) => console.error("PAGEERROR:", err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") console.error("CONSOLE:", msg.text());
  });
  await page.goto("/tests/mount.html?entry=/tests/remote-model-providers.fixture.ts");

  const fromHost = page.getByRole("region", { name: "From host" });
  await expect(fromHost).toBeVisible();
  await expect(fromHost.getByText("Host OpenAI", { exact: true })).toBeVisible();
  await expect(fromHost.getByText(/From host \(read-only\)/)).toBeVisible();

  const toggleGroup = fromHost.getByRole("group", { name: "Execution target for Host OpenAI" });
  const remoteBtn = toggleGroup.getByRole("button", { name: "Remote", exact: true });
  const proxyBtn = toggleGroup.getByRole("button", { name: "Proxy", exact: true });
  await expect(remoteBtn).toHaveAttribute("aria-pressed", "true");
  await expect(proxyBtn).toHaveAttribute("aria-pressed", "false");

  await proxyBtn.click();
  await expect(proxyBtn).toHaveAttribute("aria-pressed", "true");
  await expect(remoteBtn).toHaveAttribute("aria-pressed", "false");

  // Open ModelPicker and verify friendly provider label "(Proxy)"
  await page.getByRole("button", { name: "Select model" }).click();
  await expect(page.getByRole("tab", { name: "Host OpenAI (Proxy)" })).toBeVisible();
});
