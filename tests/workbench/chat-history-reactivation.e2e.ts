import { expect, test } from "./fixtures.ts";

for (const [mount, name] of [
  ["mountInitialHistoryRetry", "revisiting a conversation retries its failed first history request"],
  ["mountRetainedHistoryRetry", "returning to a retained chat tab retries its failed first history request"],
  ["mountSharedInitialHistoryRetry", "lazy history reads and initial activation share one history request"],
] as const) {
  test(name, async ({ page }) => {
    await page.route("**/chat-history-reactivation-fixture", (route) =>
      route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }),
    );
    await page.goto("/chat-history-reactivation-fixture");
    const shared = await page.evaluate(async (mount) =>
      (await import("/tests/chat-history-view-owner.fixture.ts"))[mount](), mount,
    );
    if (mount === "mountSharedInitialHistoryRetry") expect(shared).toBe(true);
    const requests = () =>
      page.evaluate(async () =>
        (await import("/tests/chat-history-view-owner.fixture.ts")).historyRequests(),
      );
    const show = (label: "First" | "Second") =>
      page.evaluate(
        async (label) =>
          (await import("/tests/chat-history-view-owner.fixture.ts")).showHistoryConversation(label),
        label,
      );

    await expect.poll(requests).toEqual({ firstLatest: 1, secondLatest: 0 });
    await expect(page.getByText("First latest prompt", { exact: true })).toHaveCount(0);
    await show("Second");
    await expect.poll(requests).toEqual({ firstLatest: 1, secondLatest: 1 });
    await show("First");
    await expect.poll(requests).toEqual({ firstLatest: 2, secondLatest: 1 });

    await show("Second");
    await show("First");
    expect(await requests()).toEqual({ firstLatest: 2, secondLatest: 1 });
    await page.evaluate(async () =>
      (await import("/tests/chat-history-view-owner.fixture.ts")).finishInitialHistoryRetry(),
    );
    await expect(page.getByText("First latest prompt", { exact: true })).toBeVisible();

    await show("Second");
    await show("First");
    await expect(page.getByText("First latest prompt", { exact: true })).toBeVisible();
    expect(await requests()).toEqual({ firstLatest: 2, secondLatest: 1 });
  });
}

test("loading history completes while the active run stream remains open", async ({ page }) => {
  await page.route("**/chat-history-active-run-fixture", (route) =>
    route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }),
  );
  await page.goto("/chat-history-active-run-fixture");
  const shared = await page.evaluate(async () =>
    (await import("/tests/chat-history-active-run.fixture.ts")).startActiveHistory(),
  );
  expect(shared).toBe(true);
  const state = () => page.evaluate(async () =>
    (await import("/tests/chat-history-active-run.fixture.ts")).activeHistoryState(),
  );
  expect(await state()).toMatchObject({ calls: 1, started: 0, completed: false });
  await page.evaluate(async () =>
    (await import("/tests/chat-history-active-run.fixture.ts")).releaseActiveHistory(),
  );
  await expect.poll(state).toEqual({
    calls: 1, started: 1, active: 1, aborted: 0, completed: true, running: true,
    messages: ["saved-history", "first-reply"],
  });

  await page.evaluate(async () =>
    (await import("/tests/chat-history-active-run.fixture.ts")).replaceActiveRun(),
  );
  await expect.poll(state).toEqual({
    calls: 2, started: 2, active: 1, aborted: 1, completed: true, running: true,
    messages: ["saved-history", "second-reply"],
  });
  await page.evaluate(async () =>
    (await import("/tests/chat-history-active-run.fixture.ts")).finishActiveRun(),
  );
  await expect.poll(state).toMatchObject({ active: 0, running: false });
  await page.evaluate(async () =>
    (await import("/tests/chat-history-active-run.fixture.ts")).disposeActiveHistory(),
  );
});

test("first activation retries history that failed in a background chat tab", async ({ page }) => {
  await page.route("**/chat-history-background-fixture", (route) =>
    route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }),
  );
  await page.goto("/chat-history-background-fixture");
  await page.evaluate(async () =>
    (await import("/tests/chat-history-view-owner.fixture.ts")).mountRetainedHistoryRetry(false),
  );
  const requests = () => page.evaluate(async () =>
    (await import("/tests/chat-history-view-owner.fixture.ts")).historyRequests(),
  );
  await expect.poll(requests).toEqual({ firstLatest: 1, secondLatest: 1 });
  await expect(page.getByRole("heading", { name: "Second conversation", exact: true })).toBeVisible();
  await page.evaluate(async () =>
    (await import("/tests/chat-history-view-owner.fixture.ts")).showHistoryConversation("First"),
  );
  await expect.poll(requests).toEqual({ firstLatest: 2, secondLatest: 1 });
  await page.evaluate(async () =>
    (await import("/tests/chat-history-view-owner.fixture.ts")).finishInitialHistoryRetry(),
  );
  await expect(page.getByText("First latest prompt", { exact: true })).toBeVisible();
});
