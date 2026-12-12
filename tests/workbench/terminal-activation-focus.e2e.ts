import { expect, test } from "./fixtures.ts";
import { observeTerminalTransport, openWorkbenchTerminals } from "./terminal-transport.ts";

async function createShell(terminals: Awaited<ReturnType<typeof openWorkbenchTerminals>>, label: string) {
  const title = label + " " + crypto.randomUUID();
  return terminals.create({ title, shell: "/bin/sh", args: ["-s"] });
}

test("switching terminals focuses the PTY or the active terminal's open Find", async ({
  page,
  request,
  server,
}) => {
  const terminals = await openWorkbenchTerminals(server, request);
  const first = await createShell(terminals, "Focus terminal");
  const second = await createShell(terminals, "Other terminal");
  const ready = new Set<string>();
  let firstInput = "";
  let firstOutput = "";
  let secondInput = "";
  observeTerminalTransport(page, {
    input(id, data) {
      if (id === first.id) firstInput += data;
      if (id === second.id) secondInput += data;
    },
    event(id, event) {
      if (id !== first.id && id !== second.id) return;
      if (event.type === "snapshot") ready.add(id);
      if (id === first.id && event.type === "data") firstOutput += event.data;
    },
  });

  try {
    await page.goto("/");
    await page.getByRole("button", { name: "Toggle bottom panel", exact: true }).click();
    const firstTab = page.getByRole("button", { name: first.title });
    const secondTab = page.getByRole("button", { name: second.title });
    const input = page.getByRole("textbox", { name: "Terminal input", exact: true });
    await expect.poll(() => ready.size).toBe(2);
    await secondTab.click();
    await firstTab.click();
    await expect(input).toBeFocused();
    await page.keyboard.type("printf '\\nHARNESS_FOCUS_OK\\n'");
    await page.keyboard.press("Enter");
    await expect.poll(() => firstOutput).toMatch(/\r?\nHARNESS_FOCUS_OK\r?\n/);
    expect(firstInput).toContain("HARNESS_FOCUS_OK");
    expect(secondInput).toBe("");

    await input.press("ControlOrMeta+f");
    const find = page.getByPlaceholder("Find", { exact: true });
    await expect(find).toBeFocused();
    await find.fill("original query");
    await secondTab.click();
    await expect(input).toBeFocused();
    await firstTab.click();
    await expect(find).toHaveValue("original query");
    await expect(find).toBeFocused();
    const previousInput = firstInput;
    await page.keyboard.type(" continued");
    await page.keyboard.press("Enter");
    await expect.poll(() => find.inputValue()).toContain("continued");
    expect(firstInput).toBe(previousInput);
    expect(secondInput).toBe("");
  } finally {
    try {
      await Promise.all([terminals.kill(first.id), terminals.kill(second.id)]);
    } finally {
      terminals.close();
    }
  }
});

test("loading a terminal inventory leaves focus where the user moved it", async ({
  page,
  request,
  server,
}) => {
  const terminals = await openWorkbenchTerminals(server, request);
  const first = await createShell(terminals, "Loading terminal");
  const second = await createShell(terminals, "Inactive terminal");
  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.routeWebSocket("**/api/transport/ws", (socket) => {
    const backend = socket.connectToServer();
    socket.onMessage(async (raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === "request" && frame.path === "/rpc/terminal.list") {
        requested.resolve();
        await release.promise;
      }
      backend.send(raw);
    });
  });

  try {
    await page.goto("/");
    await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
    const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
    await expect(composer).toBeVisible();
    await page.getByRole("button", { name: "Toggle bottom panel", exact: true }).click();
    await requested.promise;
    await composer.fill("Keep the draft");
    await expect(composer).toBeFocused();

    release.resolve();
    await expect(page.getByRole("button", { name: first.title })).toBeVisible();
    await expect(page.getByRole("button", { name: second.title })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Terminal input", exact: true })).toBeVisible();
    await expect(composer).toBeFocused();
    await page.keyboard.type(" intact");
    await expect(composer).toHaveValue("Keep the draft intact");
  } finally {
    release.resolve();
    try {
      await Promise.all([terminals.kill(first.id), terminals.kill(second.id)]);
    } finally {
      terminals.close();
    }
  }
});
