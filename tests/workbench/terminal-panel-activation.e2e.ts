import { mockTerminalTransport } from "./terminal-transport.ts";
import { expect, test } from "./fixtures.ts";

test("only a mounted terminal panel creates a shell after loading an empty inventory", async ({
  page,
}) => {
  await page.goto("/tests/empty.html");
  const activation = await page.evaluate(async () =>
    (await import("/tests/terminal-panel-activation.fixture.ts")).observePanelActivation(),
  );
  expect(activation).toEqual({ inventoryPending: true, afterUnmount: 0, afterRemount: 1 });
});

test("reopening the terminal panel shares the pending default shell but allows requesting another", async ({
  page,
}) => {
  const initialShell = Promise.withResolvers<void>();
  let inventoryReads = 0;
  let creationRequests = 0;
  await mockTerminalTransport(page, {
    list() {
      inventoryReads += 1;
      return [];
    },
    async create() {
      const index = ++creationRequests;
      if (index === 1) await initialShell.promise;
      return {
        id: "shell-" + index,
        title: index === 1 ? "Default shell" : "Explicit shell",
        cwd: "/workspace",
        pid: index,
        cols: 80,
        rows: 24,
        exited: false,
        exitCode: null,
      };
    },
  });
  await page.goto("/");
  const requests = () => ({ inventoryReads, creationRequests });
  const toggle = page.getByRole("button", { name: "Toggle bottom panel", exact: true });
  const newTerminal = page.getByRole("button", { name: "New Terminal", exact: true });
  try {
    await toggle.click();
    await expect(newTerminal).toBeVisible();
    await expect.poll(requests).toEqual({ inventoryReads: 1, creationRequests: 1 });

    await toggle.click();
    await expect(newTerminal).not.toBeInViewport();
    await toggle.click();
    await expect(newTerminal).toBeVisible();
    await expect(page.getByText("No active terminals", { exact: true })).toBeVisible();
    await expect.poll(requests).toEqual({ inventoryReads: 1, creationRequests: 1 });

    await newTerminal.click();
    await expect(page.getByRole("button", { name: "Explicit shell", exact: true })).toBeVisible();
    initialShell.resolve();
    await expect(page.getByRole("button", { name: "Default shell", exact: true })).toBeVisible();
    expect(requests()).toEqual({ inventoryReads: 1, creationRequests: 2 });
  } finally {
    initialShell.resolve();
  }
});

test("failed terminal inventory refresh clears loading and preserves the error without creating a default shell", async ({
  page,
}) => {
  let inventoryReads = 0;
  let creationRequests = 0;
  await mockTerminalTransport(page, {
    list() {
      inventoryReads += 1;
      throw new Error("Terminal backend unavailable");
    },
    create() {
      creationRequests += 1;
      throw new Error("Unexpected default creation");
    },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Toggle bottom panel", exact: true }).click();
  await expect(page.getByText("Terminal backend unavailable")).toBeVisible();
  await expect(page.getByText("No active terminals", { exact: true })).toBeVisible();
  await expect(page.getByText("Loading terminals…", { exact: true })).toHaveCount(0);
  expect({ inventoryReads, creationRequests }).toEqual({ inventoryReads: 1, creationRequests: 0 });
});
