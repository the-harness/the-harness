import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStreamContract, stream } from "@harness/stream";
import { z } from "zod";

const bucketName = z.string().min(1);

export const ConfigStreamEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("snapshot"),
    entries: z.array(z.tuple([z.string(), z.unknown()])).readonly(),
  }),
  z.object({
    type: z.literal("set"),
    key: z.string(),
    value: z.unknown(),
  }),
  z.object({
    type: z.literal("delete"),
    key: z.string(),
  }),
  z.object({
    type: z.literal("clear"),
  }),
]);

export type ConfigStreamEvent = z.infer<typeof ConfigStreamEventSchema>;

export const ConfigRpcContract = defineRpcContract("config", {
  set: rpc.call(z.object({ bucket: bucketName, key: z.string(), value: z.unknown() }), z.void()),
  delete: rpc.call(z.object({ bucket: bucketName, key: z.string() }), z.void()),
  clear: rpc.call(z.object({ bucket: bucketName }), z.void()),
});

export const ConfigStreamContract = defineStreamContract("config", {
  subscribe: stream.channel(z.object({ bucket: bucketName }), ConfigStreamEventSchema),
});
