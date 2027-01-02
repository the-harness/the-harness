import { defineSetup, inject } from "@harness/di";
import { PtcNamespacesService, type PtcNamespace } from "./index.ts";

export const usePtcNamespace = defineSetup((namespace: PtcNamespace) => {
  inject(PtcNamespacesService).useNamespace(namespace);
});
