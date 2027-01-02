import { expect, it } from "vite-plus/test";
import { effectScope } from "../../apps/web/src/reactivity.ts";
import { UiNotificationService } from "../../packages/ui-notifications/src/index.ts";

it("keeps pending requests and action labels owned by the service", async () => {
  const owner = effectScope(true);
  const service = owner.run(() => new UiNotificationService())!;
  try {
    const actions = ["Continue", "Cancel"];
    const options = { message: "Review", severity: "info" as const, actions, modal: true };
    const result = service.showMessage(options);
    const request = service.prompts.value[0]!;
    actions[0] = "Changed";
    options.message = "Changed";
    expect(Reflect.set(request.actions, "0", "Changed")).toBe(false);
    expect(Reflect.set(request, "message", "Changed")).toBe(false);
    expect(Reflect.set(service.prompts.value, "length", 0)).toBe(false);
    expect(Reflect.set(service.prompts, "value", [])).toBe(true);
    expect(service.prompts.value).toHaveLength(1);
    expect(request.actions).toEqual(["Continue", "Cancel"]);
    expect(request.message).toBe("Review");
    service.info("Transient");
    service.info("Transient");
    expect(service.prompts.value).toHaveLength(2);
    service.dismiss();
    expect(service.prompts.value).toEqual([request]);
    request.finish(1);
    expect(await result).toBe(1);
    expect(service.prompts.value).toEqual([]);
    const pending = service.showMessage(options);
    owner.stop();
    expect(await pending).toBeUndefined();
    expect(service.prompts.value).toEqual([]);
  } finally {
    owner.stop();
  }
});
