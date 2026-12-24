import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";

export const ChatControlRpcContract = defineRpcContract("chatControl", {
  abort: rpc.call(z.void(), z.boolean()),
  resume: rpc.call(z.void(), z.void()),
  steer: rpc.call(z.void(), z.void()),
});

export const ChatControlStateSyncContract = defineStateSyncContract("chatControl", {
  active: stateSync.value(z.boolean()),
  notice: stateSync.value(z.string()),
});
