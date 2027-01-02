import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";
import { ModelSelectionConfigureSchema, type ChatModel } from "./types.ts";

export const ModelSelectionRpcContract = defineRpcContract("modelSelection", {
  configure: rpc.call(ModelSelectionConfigureSchema, z.void()),
});

export const ModelSelectionStateSyncContract = defineStateSyncContract("modelSelection", {
  models: stateSync.value(z.custom<readonly ChatModel[]>()),
});
