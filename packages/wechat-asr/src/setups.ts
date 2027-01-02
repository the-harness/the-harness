import { AsrService } from "@harness/asr";
import { defineSetup, inject } from "@harness/di";
import { onScopeDispose } from "reactivity";
import { WechatAsrProvider, type WechatAsrOptions } from "./index.ts";

export const useWechatAsrProvider = defineSetup((options: WechatAsrOptions = {}) => {
  const asr = inject(AsrService);
  const provider = new WechatAsrProvider(options);
  asr.useProvider(provider);
  onScopeDispose(() => provider.dispose());
});
