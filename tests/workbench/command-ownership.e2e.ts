import { expect, test } from "./component-fixtures.ts";

test("commands stop dispatching with their registering scope", async ({ page }) => {
  await page.route("**/command-ownership-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Command ownership</title>",
    }),
  );
  await page.goto("/command-ownership-fixture");
  const result = await page.evaluate(async (moduleUrl) => {
    const { Scope, UiCommandsService, watch } = (await import(
      moduleUrl
    )) as typeof import("../../apps/web/tests/workbench.fixture.ts");
    const root = Scope.createRoot();
    try {
      root.provide(UiCommandsService);
      const service = root.get(UiCommandsService);
      const first = root.createChild();
      const id = "workbench.session-action";
      const calls: string[] = [];
      root.run(() =>
        watch(
          service.commands,
          (commands) => {
            if (commands.some((command) => command.id === id)) first.dispose();
          },
          { flush: "sync", once: true },
        ),
      );

      first.run(() => service.useCommand(id, () => calls.push("retired")));
      const firstDisposed = first.isDisposed;
      const listedAfterPublication = service.commands.value.some((command) => command.id === id);
      const retiredDispatch = await service.execute(id);

      const replacement = root.createChild();
      let dispatchDuringDisposal: Promise<unknown> | undefined;
      replacement.onDispose(() => {
        dispatchDuringDisposal = service.execute(id, "during disposal");
      });
      replacement.run(() =>
        service.useCommand(id, (reason: string) => {
          calls.push(reason);
          return "handled";
        }),
      );

      const currentResult = await service.execute(id, "while active");
      replacement.dispose();
      const disposalDispatch = await dispatchDuringDisposal;
      return {
        firstDisposed,
        listedAfterPublication,
        retiredDispatchRejected: retiredDispatch === undefined,
        currentResult,
        disposalDispatchRejected:
          dispatchDuringDisposal !== undefined && disposalDispatch === undefined,
        listedAfterDisposal: service.has(id),
        calls,
      };
    } finally {
      root.dispose();
    }
  }, "/tests/workbench.fixture.ts");

  expect(result).toEqual({
    firstDisposed: true,
    listedAfterPublication: false,
    retiredDispatchRejected: true,
    currentResult: "handled",
    disposalDispatchRejected: true,
    listedAfterDisposal: false,
    calls: ["while active"],
  });
});

test("commands detach when an earlier cleanup throws", async ({ page }) => {
  await page.route("**/command-ownership-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Command ownership</title>",
    }),
  );
  await page.goto("/command-ownership-fixture");
  const result = await page.evaluate(async (moduleUrl) => {
    const { Scope, UiCommandsService } = (await import(
      moduleUrl
    )) as typeof import("../../apps/web/tests/workbench.fixture.ts");
    const root = Scope.createRoot();
    try {
      root.provide(UiCommandsService);
      const service = root.get(UiCommandsService);
      const id = "workbench.session-action";
      const first = root.createChild();
      first.onDispose(() => {
        throw new Error("earlier cleanup failed");
      });
      first.run(() => service.useCommand(id, () => "retired"));
      let disposalError: unknown;
      try {
        first.dispose();
      } catch (error) {
        disposalError = error;
      }

      const listedAfterFailedDisposal = service.commands.value.some(
        (command) => command.id === id,
      );
      const hasAfterFailedDisposal = service.has(id);
      const retiredDispatch = await service.execute(id);

      const replacement = root.createChild();
      let registrationError: unknown;
      try {
        replacement.run(() => service.useCommand(id, () => "fresh"));
      } catch (error) {
        registrationError = error;
      }
      const listedAfterReuse = service.commands.value.some((command) => command.id === id);
      const replacementResult = await service.execute(id);
      replacement.dispose();

      return {
        disposed: first.isDisposed,
        disposalFailed: disposalError !== undefined,
        listedAfterFailedDisposal,
        hasAfterFailedDisposal,
        retiredDispatchRejected: retiredDispatch === undefined,
        registrationFailed: registrationError !== undefined,
        listedAfterReuse,
        replacementResult,
        listedAfterReplacementDisposal: service.has(id),
      };
    } finally {
      root.dispose();
    }
  }, "/tests/workbench.fixture.ts");

  expect(result).toEqual({
    disposed: true,
    disposalFailed: true,
    listedAfterFailedDisposal: false,
    hasAfterFailedDisposal: false,
    retiredDispatchRejected: true,
    registrationFailed: false,
    listedAfterReuse: true,
    replacementResult: "fresh",
    listedAfterReplacementDisposal: false,
  });
});
