import { defineRpcContract, rpc } from "@harness/rpc";
import { z } from "zod";
import type { ChatTurnOutlineEntry } from "./types.ts";

export const ChatOutlineRpcContract = defineRpcContract("chatOutline", {
  loadTurnOutline: rpc.call(z.void(), z.custom<readonly ChatTurnOutlineEntry[]>()),
});
