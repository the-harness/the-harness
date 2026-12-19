import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

const failure = "Session rename denied. Try again.";

async function openConversation(page: Page) {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async () =>
    (await import("/tests/workbench-workspace.fixture.ts")).launchSession({ prompt: "" }),
  );
  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await expect(composer).toBeVisible();
  await page.getByRole("button", { name: "Select agent preset", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
  return composer;
}

test("a rejected title command keeps the command available for a successful retry", async ({ page }) => {
  let attempts = 0;
  const logged: string[] = [];
  page.on("console", message => {
    if (message.type() === "error") logged.push(message.text());
  });
  await page.routeWebSocket("**/api/transport/ws", socket => {
    const server = socket.connectToServer();
    socket.onMessage(raw => {
      const frame = JSON.parse(String(raw));
      if (frame.type === "request" && frame.route === "rpc:session-title.rename") {
        attempts++;
        if (attempts === 1) {
          socket.send(JSON.stringify({ type: "response", id: frame.id, ok: false, error: failure }));
          return;
        }
      }
      server.send(raw);
    });
  });

  const composer = await openConversation(page);
  await composer.fill("/title Release plan");
  await composer.press("Enter");
  await expect.poll(() => logged.some(message => message.includes(failure))).toBe(true);
  if (process.env.TITLE_FAILURE_SCREENSHOT && process.env.TITLE_FAILURE_PHASE === "before") {
    await page.screenshot({ path: process.env.TITLE_FAILURE_SCREENSHOT, animations: "disabled" });
  }
  await expect(page.getByText(failure, { exact: true })).toBeVisible();
  await expect(page.getByText(failure, { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(composer).toHaveValue("/title Release plan");
  await expect(page.getByRole("heading", { name: "New conversation", exact: true })).toBeVisible();
  if (process.env.TITLE_FAILURE_SCREENSHOT && process.env.TITLE_FAILURE_PHASE !== "before") {
    await page.screenshot({ path: process.env.TITLE_FAILURE_SCREENSHOT, animations: "disabled" });
  }

  await composer.press("Enter");
  await expect(page.getByRole("heading", { name: "Release plan", exact: true })).toBeVisible();
  await expect(composer).toHaveValue("");
  expect(attempts).toBe(2);
});

test("a late title command rejection preserves a replacement draft", async ({ page }) => {
  let reject: (() => void) | undefined;
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.routeWebSocket("**/api/transport/ws", socket => {
    const server = socket.connectToServer();
    socket.onMessage(raw => {
      const frame = JSON.parse(String(raw));
      if (frame.type === "request" && frame.route === "rpc:session-title.rename") {
        reject = () => socket.send(JSON.stringify({ type: "response", id: frame.id, ok: false, error: failure }));
        return;
      }
      server.send(raw);
    });
  });

  const composer = await openConversation(page);
  await composer.fill("/title Release plan");
  await composer.press("Enter");
  await expect.poll(() => Boolean(reject)).toBe(true);
  await composer.fill("Continue reviewing the release notes.");
  reject!();
  await expect(page.getByText(failure, { exact: true })).toBeVisible();
  await expect(composer).toHaveValue("Continue reviewing the release notes.");
  await expect(page.getByRole("heading", { name: "New conversation", exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("a launched title waits for session creation and handles an ignored rejection", async ({ page }) => {
  let holdCreations = false;
  let create: (() => void) | undefined;
  let renameCalls = 0;
  const errors: string[] = [];
  const logged: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") logged.push(message.text());
  });
  await page.routeWebSocket("**/api/transport/ws", socket => {
    const server = socket.connectToServer();
    socket.onMessage(raw => {
      const frame = JSON.parse(String(raw));
      if (frame.type === "request" && frame.route === "rpc:sessions.create" && holdCreations) {
        create = () => server.send(raw);
        return;
      }
      if (frame.type === "request" && frame.route === "rpc:session-title.rename") {
        renameCalls++;
        socket.send(JSON.stringify({ type: "response", id: frame.id, ok: false, error: failure }));
        return;
      }
      server.send(raw);
    });
  });
  await page.goto("/");
  await waitForWorkbench(page);
  holdCreations = true;
  await page.evaluate(async () =>
    (await import("/tests/workbench-workspace.fixture.ts")).launchSession({
      title: "Release plan",
      prompt: "Discuss release readiness.",
    }),
  );
  await expect.poll(() => Boolean(create)).toBe(true);
  expect(renameCalls).toBe(0);
  create!();
  await expect.poll(() => logged.some(message => message.includes(failure))).toBe(true);
  await expect(page.getByRole("textbox", { name: "Message Harness", exact: true })).toHaveValue("Discuss release readiness.");
  expect(renameCalls).toBe(1);
  expect(errors).toEqual([]);
});
