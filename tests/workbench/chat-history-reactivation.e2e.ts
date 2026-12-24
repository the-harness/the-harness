import { expect, test } from "./fixtures.ts";

for (const [mount, name] of [
  ["mountInitialHistoryRetry", "revisiting a conversation retries its failed first history stream"],
  ["mountRetainedHistoryRetry", "returning to a retained chat tab retries its failed first history stream"],
  ["mountSharedInitialHistoryRetry", "repeated activation keeps one history stream"],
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
    const latest = page.getByText("First latest prompt", { exact: true });

    // The first subscription failed; the transcript retries on its own without a re-activation.
    await expect.poll(requests).toEqual({ firstStarts: 1, secondStarts: 0 });
    await expect(latest).toHaveCount(0);
    await expect.poll(requests, { timeout: 10_000 }).toEqual({ firstStarts: 2, secondStarts: 0 });
    await expect(latest).toBeVisible();

    await show("Second");
    await expect.poll(requests).toEqual({ firstStarts: 2, secondStarts: 1 });
    await show("First");
    await expect(latest).toBeVisible();
    expect(await requests()).toEqual({ firstStarts: 2, secondStarts: 1 });
  });
}

test("the snapshot and later runs share one open substream", async ({ page }) => {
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
  // Activation renders the committed tail from the subscription's first frame.
  await expect.poll(state).toEqual({
    started: 1, active: 1, aborted: 0,
    messages: ["saved-history", "first-reply"],
  });

  await page.evaluate(async () =>
    (await import("/tests/chat-history-active-run.fixture.ts")).replaceActiveRun(),
  );
  // The transcript keeps one subscription open: a new run arrives as an update, not a resubscribe.
  await expect.poll(state).toEqual({
    started: 1, active: 1, aborted: 0,
    messages: ["saved-history", "second-reply"],
  });
  await page.evaluate(async () =>
    (await import("/tests/chat-history-active-run.fixture.ts")).finishActiveRun(),
  );
  // The subscription spans the service lifetime, not a single run.
  await expect.poll(state).toMatchObject({ started: 1, active: 1 });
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
  await expect(page.getByRole("heading", { name: "Second conversation", exact: true })).toBeVisible();
  // The background tab still opens its stream; the failed first attempt retries on its own.
  await expect.poll(requests, { timeout: 10_000 }).toEqual({ firstStarts: 2, secondStarts: 1 });
  await page.evaluate(async () =>
    (await import("/tests/chat-history-view-owner.fixture.ts")).showHistoryConversation("First"),
  );
  await expect(page.getByText("First latest prompt", { exact: true })).toBeVisible();
});
