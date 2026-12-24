import { ref } from "vue";

export const catalogRefreshTick = ref(0);

export function requestCatalogRefresh(): void {
  catalogRefreshTick.value += 1;
}
