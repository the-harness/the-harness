import { readFileSync } from "node:fs";
import { Context } from "@harness/context";
import { CwdService } from "@harness/cwd";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { ExecutorTarget, useExecutorTargets } from "@harness/executor-manager";
import { FsService, OsFsPath, type FsExecutorId } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import { StreamClientService, type StreamApiClient } from "@harness/stream";
import { TextBlock } from "@harness/llm";
import {
  createOsPathResolver,
  createReadCapabilities,
  createWriteCapabilities,
  fsDeclaration,
  useFsNamespace,
  useScratchNamespace,
} from "./fs.ts";
import { type PtcDeclaration, type PtcExecutionContext } from "@harness/ptc-namespaces";
import { usePtcNamespace } from "@harness/ptc-namespaces/setups";
import { TransportClient } from "@harness/transport";
import { runBash, type BashResult } from "./bash.ts";
import { type theBash } from "./executor.ts";

const THE_EXECUTOR_PACKAGE = { id: "@harness/the-tools/executor", revision: "v1" } as const;

export {
  createOsPathResolver,
  createReadCapabilities,
  createWriteCapabilities,
  fsDeclaration,
  useFsNamespace,
  useScratchNamespace,
};

const BASH_DECLARATIONS = readFileSync(
  new URL("./declarations/bash.d.ts", import.meta.url),
  "utf8",
).trim();

const bashDeclaration: PtcDeclaration = {
  declarations: BASH_DECLARATIONS,
};

function sanitizeJsId(raw: string): string {
  const s = raw.replace(/[^A-Za-z0-9_$]/g, "_");
  return /^[0-9]/.test(s) ? `_${s}` : s;
}

function buildBashEnv(sessionId: string): Record<string, string> {
  return {
    ...process.env,
    HARNESS_SESSION_ID: sessionId,
  } as Record<string, string>;
}

function createBashCapabilities(options: {
  readonly localCwd: string;
  readonly env: Record<string, string>;
  readonly ctx: PtcExecutionContext;
  readonly remoteBash?: StreamApiClient<typeof theBash>;
}) {
  const { localCwd, env, ctx, remoteBash } = options;

  return {
    async bash(command: string, opts?: { timeout?: number }): Promise<BashResult> {
      try {
        let result: BashResult | undefined;
        if (remoteBash) {
          for await (const event of remoteBash.exec(
            { command, timeout: opts?.timeout, env },
            ctx.signal,
          )) {
            if (event.type === "done") result = event.result;
          }
          if (!result) {
            throw new Error("Remote bash stream ended without result");
          }
        } else {
          result = await runBash(command, localCwd, {
            signal: ctx.signal,
            timeoutMs: opts?.timeout,
            env,
          });
        }
        ctx.log({
          type: result.exitCode === 0 ? "info" : "warn",
          op: "bash",
          blocks: [TextBlock.create({ text: `exit=${result.exitCode}` })],
        });
        return result;
      } catch (err) {
        ctx.log({
          type: "error",
          op: "bash",
          blocks: [TextBlock.create({ text: err instanceof Error ? err.message : String(err) })],
        });
        throw err;
      }
    },
  };
}

export const useExecutorNamespaces = defineSetup(() => {
  let remoteCount = 0;
  useExecutorTargets(THE_EXECUTOR_PACKAGE, () => {
    const fs = inject(FsService);
    const harnessId = inject(HarnessIdentityService).id;
    const target = optionalInject(ExecutorTarget);
    const cwd = target ? target.cwd : inject(CwdService).cwd;
    const cwdPath = OsFsPath.create({
      harnessId,
      ...(target && target.executorId !== "local"
        ? { executorId: target.executorId as FsExecutorId }
        : {}),
      path: cwd,
    });
    const sessionId = optionalInject(Context)?.id ?? "default";
    const env = buildBashEnv(sessionId);
    const remoteBash = optionalInject(TransportClient)
      ? inject(StreamClientService).use<typeof theBash>("the-bash")
      : undefined;

    let name = "Local";
    let description = `Local workspace (${cwd})`;
    if (target && target.executorId !== "local") {
      remoteCount++;
      name = target.prefix
        ? sanitizeJsId(target.prefix)
        : remoteCount === 1
          ? "SshDev"
          : `SshDev_${remoteCount}`;
      description = `Remote executor workspace (${cwd})`;
    }

    const resolvePath = createOsPathResolver(cwdPath);
    usePtcNamespace({
      name,
      description,
      declarations: `declare const ${name}: FsReadCapabilities & FsWriteCapabilities & BashCapabilities;`,
      requires: [fsDeclaration, bashDeclaration],
      create: (ctx: PtcExecutionContext) => ({
        ...createReadCapabilities({ fs, resolvePath, ctx }),
        ...createWriteCapabilities({ fs, resolvePath, ctx }),
        ...createBashCapabilities({ localCwd: cwd, env, ctx, remoteBash }),
      }),
    });
  });
});
