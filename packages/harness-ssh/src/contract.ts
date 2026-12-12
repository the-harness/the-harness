import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStreamContract, stream } from "@harness/stream";
import { z } from "zod";

export const AddSshHarnessInputSchema = z.object({
  name: z.string().min(1),
  host: z.string().min(1),
  port: z.number().int().positive().optional(),
  identityFile: z.string().min(1).optional(),
  remoteCommand: z.string().min(1).optional(),
});

export type AddSshHarnessInput = z.infer<typeof AddSshHarnessInputSchema>;

export const SshConfigHostSchema = z.object({
  alias: z.string(),
  hostName: z.string().optional(),
  user: z.string().optional(),
  port: z.number().int().positive().optional(),
  identityFile: z.string().optional(),
});

export type SshConfigHost = z.infer<typeof SshConfigHostSchema>;

export const SshPromptSchema = z.object({
  id: z.string(),
  harnessId: z.string(),
  host: z.string(),
  prompt: z.string(),
  kind: z.enum(["password", "host-key"]),
});

export type SshPrompt = z.infer<typeof SshPromptSchema>;

export const SshHarnessRpcContract = defineRpcContract("sshHarness", {
  add: rpc.call(AddSshHarnessInputSchema, z.object({ harnessId: z.string() })),
  remove: rpc.call(z.object({ harnessId: z.string() }), z.void()),
  listConfigHosts: rpc.call(z.void(), z.array(SshConfigHostSchema)),
  addConfigHost: rpc.call(SshConfigHostSchema, z.void()),
  respondPrompt: rpc.call(
    z.object({ id: z.string(), value: z.string().optional() }),
    z.void(),
  ),
});

export const SshHarnessStreamContract = defineStreamContract("sshHarness", {
  prompts: stream.channel(z.void(), SshPromptSchema),
});
