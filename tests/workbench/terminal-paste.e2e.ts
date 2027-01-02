import { observeTerminalTransport, openWorkbenchTerminals } from "./terminal-transport.ts";
import { expect, test } from "./fixtures.ts";

test("the focused terminal sends one input for a browser clipboard shortcut", async ({
  context,
  page,
  request,
  server,
}) => {
  const title = `Terminal paste ${crypto.randomUUID()}`;
  const terminals = await openWorkbenchTerminals(server, request);
  const { id } = await terminals.create({ title, shell: "/bin/sh", args: ["-s"] });
  try {
    const inputs: string[] = [];
    let connected = false;
    observeTerminalTransport(page, {
      event(terminalId, event) {
        if (terminalId === id && event.type === "snapshot") connected = true;
      },
      input(terminalId, data) {
        if (terminalId === id) inputs.push(data);
      },
    });
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/");
    await page.getByRole("button", { name: "Toggle bottom panel" }).click();
    await page.getByRole("button", { name: title }).click();
    await expect.poll(() => connected).toBe(true);

    const input = page.locator(".xterm:visible .xterm-helper-textarea");
    await input.focus();
    const text = "clipboard text for one terminal input";
    const clipboard = await page.evaluateHandle(async (text) => {
      await navigator.clipboard.writeText(text);
      const read = navigator.clipboard.readText.bind(navigator.clipboard);
      let reads = 0;
      Object.defineProperty(navigator.clipboard, "readText", {
        value: () => {
          reads++;
          return read();
        },
      });
      return {
        get reads() {
          return reads;
        },
      };
    }, text);

    await page.keyboard.press("ControlOrMeta+v");
    await expect.poll(() => inputs.length).toBeGreaterThan(0);
    expect(await clipboard.evaluate(({ reads }) => reads)).toBe(0);
    expect(inputs).toEqual([text]);
    await expect(input).toBeFocused();
  } finally {
    try {
      await terminals.kill(id);
    } finally {
      terminals.close();
    }
  }
});
