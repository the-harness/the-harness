import { watch, type Ref, type WatchSource } from "vue";

// Keeps a capped scrollable container pinned to its latest output while active, pausing if the user scrolls up.
export function useAutoScrollTail(
  container: Ref<HTMLElement | undefined>,
  isActive: () => boolean,
  triggers: readonly WatchSource<unknown>[],
): { onScroll: () => void; reset: () => void } {
  let follow = true;

  function onScroll() {
    const el = container.value;
    if (!el) return;
    follow = el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
  }

  function reset() {
    follow = true;
  }

  watch(
    triggers,
    () => {
      const el = container.value;
      if (!el || !follow || !isActive()) return;
      el.scrollTop = el.scrollHeight;
    },
    { flush: "post" },
  );

  return { onScroll, reset };
}
