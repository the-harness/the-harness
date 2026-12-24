import type { AgentPresetId } from "@harness/agent-preset/types";
import { execFile } from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { findAcpCatalogTemplate } from "./catalog.ts";
import type { AcpAgentSummary, AcpQuota } from "./contract.ts";

const execFileAsync = promisify(execFile);

const AgyUsageResponseSchema = z.object({
  status: z.string(),
  error: z.string().optional(),
  command: z
    .object({
      name: z.literal("usage"),
      data: z.object({
        groups: z.array(
          z.object({
            name: z.string(),
            buckets: z.array(
              z.object({
                id: z.string(),
                name: z.string(),
                window: z.string(),
                remaining_fraction: z.number().min(0).max(1).nullish(),
                reset_time: z.string().nullish(),
              }),
            ),
          }),
        ),
      }),
    })
    .optional(),
});

export async function fetchAcpQuota(
  id: AgentPresetId,
  configured: AcpAgentSummary | undefined,
): Promise<AcpQuota> {
  const template = findAcpCatalogTemplate(id);
  const command = configured?.command ?? template?.command;
  const env = configured?.env ?? template?.env;
  if (!command || (id !== "antigravity" && basename(command) !== "agy")) {
    throw new Error(`Quota lookup is not supported for '${id}'.`);
  }

  const { stdout } = await execFileAsync(command, ["-p", "/usage", "--output-format", "json"], {
    env: { ...process.env, ...env },
    timeout: 18_000,
    maxBuffer: 1024 * 1024,
  });

  const parsed = AgyUsageResponseSchema.parse(JSON.parse(stdout));
  if (parsed.status !== "SUCCESS" || !parsed.command) {
    throw new Error(parsed.error ?? "Failed to read Antigravity quota.");
  }

  return {
    groups: parsed.command.data.groups.map((group) => ({
      name: group.name,
      buckets: group.buckets.map((bucket) => ({
        id: bucket.id,
        name: bucket.name,
        window: bucket.window,
        remainingPercent:
          typeof bucket.remaining_fraction === "number"
            ? Math.round(bucket.remaining_fraction * 100)
            : null,
        resetTime:
          bucket.reset_time && Date.parse(bucket.reset_time) > 0 ? bucket.reset_time : null,
      })),
    })),
  };
}
