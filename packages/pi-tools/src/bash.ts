// Copyright (c) 2025 Mario Zechner. Portions adapted from pi under the MIT License (see ../LICENSE.pi and ../../NOTICE).

import { Context } from "@harness/context";
import { CwdService } from "@harness/cwd";
import { optionalInject } from "@harness/di";
import { ModelSelectionService, ReasoningField } from "@harness/model-selection";
import { ExtensibleFields } from "@harness/variants";
import {
  runLocalBash,
  type LocalBashOptions,
  type LocalBashResult,
} from "./executor/bash.ts";

export interface BashExecutionOptions extends Omit<LocalBashOptions, "env"> {}

export type BashOperations = NonNullable<LocalBashOptions["operations"]>;

export type BashExecutionResult = LocalBashResult;

export function buildPiBashEnv(sessionId: string): Record<string, string> {
  const modelSelection = optionalInject(ModelSelectionService);
  const env: Record<string, string> = { PI_SESSION_ID: sessionId };
  if (!modelSelection) return env;
  const model = modelSelection.current;
  const reasoning = modelSelection.modelScope?.getOptional(ExtensibleFields)?.get(ReasoningField);
  const provider = modelSelection.model?.provider;
  if (provider) env.PI_PROVIDER = provider;
  if (model) env.PI_MODEL = model;
  if (reasoning !== undefined && reasoning !== false) {
    env.PI_REASONING_LEVEL = reasoning === true ? "medium" : reasoning;
  }
  return env;
}

export function createBashExecutor(
  sessionId = optionalInject(Context)?.id ?? "default",
): (command: string, options: BashExecutionOptions) => Promise<BashExecutionResult> {
  const cwdService = optionalInject(CwdService);
  const piEnv = buildPiBashEnv(sessionId);
  return (command, options) =>
    runLocalBash(command, cwdService?.cwd ?? process.cwd(), {
      ...options,
      env: { ...process.env, ...piEnv },
    });
}


