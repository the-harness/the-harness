import { defineSetup, inject } from "@harness/di";
import { UiShareService } from "@harness/share/ui";
import HostShareView from "./ui/HostShareView.vue";

export const useShareHostWorkbench = defineSetup(() => {
  inject(UiShareService).useTransport({
    id: "host",
    label: "Local / LAN",
    component: HostShareView,
  });
});
