import { onScopeDispose, ref, watch, type Ref } from "vue";

export function useElapsedClock(active: Readonly<Ref<boolean>>) {
  const now = ref(Date.now());
  let timer: ReturnType<typeof setInterval> | undefined;
  function stop() {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  }
  watch(active, (running) => {
    stop();
    now.value = Date.now();
    if (running) timer = setInterval(() => { now.value = Date.now(); }, 1000);
  }, { immediate: true });
  onScopeDispose(stop);
  return now;
}
