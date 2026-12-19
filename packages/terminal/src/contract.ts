import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStreamContract, stream } from "@harness/stream";
import { z } from "zod";

const id = z.string().min(1);
const target = z.object({ id });
const dimensions = { cols: z.number(), rows: z.number() };
const interaction = z.object({ isInteractedWith: z.boolean() });
const info = z.object({
  id,
  title: z.string(),
  cwd: z.string(),
  pid: z.number(),
  ...dimensions,
  exited: z.boolean(),
  exitCode: z.number().nullable(),
  createdAt: z.number(),
  ...interaction.shape,
});

const event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("snapshot"), info, data: z.string() }),
  z.object({ type: z.literal("data"), data: z.string() }),
  z.object({ type: z.literal("exit"), exitCode: z.number() }),
  z.object({ type: z.literal("resize"), ...dimensions }),
  z.object({ type: z.literal("state"), state: interaction }),
  z.object({ type: z.literal("removed") }),
  z.object({ type: z.literal("missing") }),
]);

export type TerminalEvent = z.infer<typeof event>;

export const TerminalRpcContract = defineRpcContract("terminal", {
  list: rpc.call(z.void(), z.array(info)),
  ensureDefault: rpc.call(z.object({ cwd: z.string().optional() }).optional(), info),
  create: rpc.call(
    z.object({
      cwd: z.string().optional(),
      shell: z.string().optional(),
      args: z.array(z.string()).optional(),
      env: z.record(z.string(), z.string().nullable().optional()).optional(),
      strictEnv: z.boolean().optional(),
      cols: dimensions.cols.optional(),
      rows: dimensions.rows.optional(),
      title: z.string().optional(),
    }),
    info,
  ),
  write: rpc.call(target.extend({ data: z.string() }), z.boolean()),
  resize: rpc.call(target.extend(dimensions), z.void()),
  kill: rpc.call(target, z.boolean()),
});

export const TerminalStreamContract = defineStreamContract("terminal", {
  events: stream.channel(target, event),
});
