import { expect, it } from "vite-plus/test";
import {
  createDescriptor,
  defineSetup,
  inject,
  onServiceInit,
  Scope,
  useServices,
} from "../../packages/di/src/index.ts";

// Mirrors a preset choosing ModelInput before super.setup(), which provides the default and
// reads the loop.
it("keeps the ModelInput a preset chooses before super.setup() without initializing a discarded loop", async () => {
  const events: string[] = [];
  class Input {}
  class CompactingInput extends Input {}
  class Loop {
    readonly input = inject(Input);
    constructor() {
      onServiceInit(() => {
        events.push(`init ${this.input.constructor.name}`);
      });
    }
  }
  const useLoopUnit = defineSetup(() => {
    events.push(`unit ${inject(Loop).input.constructor.name}`);
  });

  const root = Scope.createRoot();
  root.setup(() => {
    useServices([[Input, createDescriptor(CompactingInput)]]);
    useServices([Input, Loop]);
    useLoopUnit();
    events.push(`outer ${inject(Loop).input.constructor.name}`);
  });
  await root.ready();
  try {
    expect(events).toEqual(["init CompactingInput", "unit CompactingInput", "outer CompactingInput"]);
  } finally {
    root.dispose();
  }
});
