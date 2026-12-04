import { createRootScope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { defineUiSlot, StatusBarSlot } from "@harness/ui-workbench";
import {
  createApp,
  defineComponent,
  effectScope,
  h,
  onScopeDispose,
  ref,
  type Component,
  type EffectScope,
} from "vue";

interface SlotProps {
  outlet: string;
  value: number;
  path: string;
}

const Slot = defineUiSlot<SlotProps>();

const Row = defineComponent({
  props: ["outlet", "value", "path", "label"],
  setup(props, { slots }) {
    const count = ref(0);
    return () =>
      h("section", { "data-row": props.label }, [
        h("p", `${props.label}: ${props.value} ${props.path}`),
        h("button", { onClick: () => count.value++ }, `${props.label} count ${count.value}`),
        h("input", { "aria-label": `${props.label} note` }),
        slots.default?.(),
      ]);
  },
});

const Used = defineComponent(
  (props: SlotProps, { slots }) =>
    () =>
      h(
        Row,
        { ...props, label: "used" },
        {
          default: () => slots.default?.({ value: props.value + 1, path: `${props.path}/used` }),
        },
      ),
  { props: ["outlet", "value", "path"] },
);

const Scoped = defineComponent(
  (props: SlotProps, { slots }) =>
    () =>
      slots.default?.({ value: props.value + 10, path: `${props.path}/scoped` }),
  { props: ["outlet", "value", "path"] },
);

const Contributed = defineComponent(
  (props: SlotProps, { slots }) =>
    () =>
      h(
        Row,
        { ...props, label: "contributed" },
        {
          default: () =>
            slots.default?.({
              value: props.value + 100,
              path: `${props.path}/contributed`,
            }),
        },
      ),
  { props: ["outlet", "value", "path"] },
);

const ChildLayer = defineComponent(
  (props: SlotProps, { slots }) =>
    () =>
      slots.default?.({ value: props.value + 1000, path: `${props.path}/child` }),
  { props: ["outlet", "value", "path"] },
);

const ScopedChildOutlet = defineComponent({
  props: {
    name: { type: String, required: true },
    withChildLayer: { type: Boolean, default: false },
  },
  setup(props) {
    const parentScope = createRootScope();
    // Unused here; replaced by injected scope below via provideScope wrapper.
    parentScope.dispose();
    return () => null;
  },
});
void ScopedChildOutlet;

const rootScope = createRootScope();
const secondRootScope = createRootScope();

const primaryApp = createApp({
  setup() {
    provideScope(rootScope);

    const values = ref({ left: 1, right: 20 });
    const showContribution = ref(true);
    const terminalLabel = ref("Result");

    const anchor = rootScope.run(() => Slot.use(Used));
    rootScope.run(() => Slot.use(Scoped, { before: anchor }));

    let contributionScope: EffectScope | undefined;
    const mountContribution = () => {
      contributionScope?.stop();
      contributionScope = rootScope.run(() => {
        const s = effectScope();
        s.run(() => Slot.use(Contributed, { after: anchor }));
        return s;
      });
    };
    mountContribution();

    let inserted: EffectScope | undefined;
    const insert = (side: "before" | "after") => {
      inserted?.stop();
      inserted = rootScope.run(() => {
        const s = effectScope();
        s.run(() => Slot.use(Used, { [side]: anchor }));
        return s;
      });
    };

    const toggleContribution = () => {
      showContribution.value = !showContribution.value;
      if (showContribution.value) {
        mountContribution();
      } else {
        contributionScope?.stop();
        contributionScope = undefined;
      }
    };

    const childWithLayer = rootScope.createChild();
    childWithLayer.run(() => Slot.use(ChildLayer));
    const childPlain = rootScope.createChild();

    const composerActive = ref(false);
    let composerScope: EffectScope | undefined;
    const ComposerBadge = defineComponent(() => () => h("span", { "data-testid": "left-composer" }, "LeftComposer"));
    const toggleComposer = () => {
      composerActive.value = !composerActive.value;
      if (composerActive.value) {
        composerScope = rootScope.run(() => {
          const s = effectScope();
          s.run(() => StatusBarSlot.use(ComposerBadge));
          return s;
        });
      } else {
        composerScope?.stop();
        composerScope = undefined;
      }
    };

    const detachedError = ref("");
    const testDetached = () => {
      const s = effectScope();
      try {
        s.run(() => Slot.use(Used));
        detachedError.value = "no-error";
      } catch (err) {
        detachedError.value = err instanceof Error ? err.message : String(err);
      } finally {
        s.stop();
      }
    };

    onScopeDispose(() => {
      inserted?.stop();
      contributionScope?.stop();
      composerScope?.stop();
      rootScope.dispose();
    });

    const ChildScopeHost = defineComponent({
      props: {
        name: { type: String, required: true },
        scope: { type: Object, required: true },
      },
      setup(childProps) {
        provideScope(childProps.scope as typeof rootScope);
        return () =>
          h("article", { "aria-label": childProps.name }, [
            h("h2", childProps.name),
            h(
              Slot as Component,
              { outlet: childProps.name, value: 1, path: childProps.name },
              {
                default: (props: SlotProps) =>
                  h("output", `${terminalLabel.value}: ${props.value} ${props.path}`),
              },
            ),
          ]);
      },
    });

    const ComposerHost = defineComponent({
      setup() {
        return () =>
          h(
            StatusBarSlot as Component,
            { sessionId: "left" },
            { default: () => h("span", { "data-testid": "left-fallback" }, "LeftFallback") },
          );
      },
    });

    return () =>
      h("main", [
        h("h1", "UI slot lifecycle"),
        h("p", "Type a note, then press ArrowUp to update that outlet without moving focus."),
        h("nav", [
          h("button", { onClick: () => insert("before") }, "Insert before"),
          h("button", { onClick: () => insert("after") }, "Insert after"),
          h("button", { onClick: () => inserted?.stop() }, "Remove inserted"),
          h("button", { onClick: toggleContribution }, "Toggle contribution"),
          h("button", { onClick: () => (terminalLabel.value = "Updated") }, "Update terminal"),
          h("button", { onClick: () => childWithLayer.dispose() }, "Dispose child scope"),
          h("button", { onClick: toggleComposer }, "Toggle left composer"),
          h("button", { onClick: testDetached }, "Test detached scope"),
        ]),
        h("p", { "data-testid": "detached-error" }, detachedError.value),
        h("section", { "data-testid": "left-workbench-composer" }, [h(ComposerHost)]),
        ...(["left", "right"] as const).map((outlet) =>
          h(
            "article",
            {
              "aria-label": outlet,
              onKeydown: (event: KeyboardEvent) => {
                if (event.key === "ArrowUp") {
                  event.preventDefault();
                  values.value[outlet]++;
                }
              },
            },
            [
              h("h2", outlet),
              h(
                Slot as Component,
                { outlet, value: values.value[outlet], path: outlet },
                {
                  default: (props: SlotProps) =>
                    h("output", `${terminalLabel.value}: ${props.value} ${props.path}`),
                },
              ),
            ],
          ),
        ),
        h(ChildScopeHost, { name: "child-with-layer", scope: childWithLayer }),
        h(ChildScopeHost, { name: "child-plain", scope: childPlain }),
      ]);
  },
});

primaryApp.mount("#app");

const secondContainer = document.createElement("div");
secondContainer.id = "app-2";
document.body.appendChild(secondContainer);

const secondApp = createApp({
  setup() {
    provideScope(secondRootScope);
    onScopeDispose(() => secondRootScope.dispose());

    const SecondComposerHost = defineComponent({
      setup() {
        return () =>
          h(
            StatusBarSlot as Component,
            { sessionId: "right" },
            { default: () => h("span", { "data-testid": "right-fallback" }, "RightFallback") },
          );
      },
    });

    return () =>
      h("section", { "data-testid": "right-workbench-composer" }, [
        h(SecondComposerHost),
        h("article", { "aria-label": "second-root" }, [
          h(
            Slot as Component,
            { outlet: "second-root", value: 1, path: "second-root" },
            { default: (props: SlotProps) => h("output", `Second: ${props.value} ${props.path}`) },
          ),
        ]),
      ]);
  },
});

secondApp.mount(secondContainer);
