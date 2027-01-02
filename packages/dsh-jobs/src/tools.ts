import { dshTool } from "@harness/dsh-tool";
import { TextBlock, ToolResultMessage } from "@harness/llm";
import { z } from "zod";
import { statusLine, type DshJobsService } from "./service.ts";

export const jobOutputParameters = z.object({
  job_id: z.string().min(1).describe("Job id returned by the tool that started the background work."),
  wait: z
    .boolean()
    .optional()
    .describe(
      "Block until the job finishes or the timeout expires; a timed-out wait leaves the job running. Defaults to false.",
    ),
  timeout_ms: z
    .number()
    .optional()
    .describe("Max wait in milliseconds with wait: true. Defaults to and is capped by configuration."),
});

export const jobListParameters = z.object({});

export const jobKillParameters = z.object({
  job_id: z.string().min(1).describe("Job id returned by the tool that started the background work."),
  reason: z.string().optional().describe("Optional short reason, recorded in the log and forwarded to the job."),
});

export function createJobOutputTool(jobs: DshJobsService) {
  return dshTool({
    name: "job_output",
    description:
      "Read a background job: output since the previous read for stream jobs, or the result of a finished final-output job.",
    parameters: jobOutputParameters,
    async execute(args, ctx) {
      const result = await jobs.readOutput(args.job_id, {
        wait: args.wait,
        timeoutMs: args.timeout_ms,
        steerSignal: args.wait ? ctx.acceptRelease() : undefined,
      });
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text: result.text })],
      });
    },
  });
}

export function createJobListTool(jobs: DshJobsService) {
  return dshTool({
    name: "job_list",
    description: "List your background jobs (running and finished) with their ids, kinds, and statuses.",
    parameters: jobListParameters,
    execute(_args, ctx) {
      const list = jobs.list();
      const text =
        list.length === 0
          ? "(no background jobs)"
          : list.map((t) => `${t.id} [${t.kind}] ${t.status} — ${t.label}`).join("\n");
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text })],
      });
    },
  });
}

export function createJobKillTool(jobs: DshJobsService) {
  return dshTool({
    name: "job_kill",
    description: "Request cancellation of a running background job.",
    parameters: jobKillParameters,
    execute(args, ctx) {
      const result = jobs.kill(args.job_id, args.reason);
      const text =
        result.outcome === "already-finished"
          ? `job ${result.job.id} had already finished ${statusLine(result.job)}`
          : `requested cancellation of job ${result.job.id}`;
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text })],
      });
    },
  });
}
