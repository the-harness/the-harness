// Copyright 2025 OpenAI. Portions adapted from OpenAI Codex under Apache License 2.0 (see ../LICENSE.codex and ../../NOTICE).

import { ImageBlock } from "@harness/llm";
import { ImageModality, ModelInputModalitiesField, type LlmModelInfo } from "@harness/model";
import type { ModelSelectionService } from "@harness/model-selection";
import { functionTool } from "@harness/tool-call";
import { viewImageParameters, type ViewImageArgs } from "./parameters.ts";

const VIEW_IMAGE_DESCRIPTION =
  "View a local image file from the filesystem when visual inspection is needed. Use this for images already available on disk.";

export function supportsImageInput(info: LlmModelInfo | undefined): boolean {
  return info === undefined
    ? true
    : (info.get(ModelInputModalitiesField) ?? []).some((modality) => modality instanceof ImageModality);
}

export function createViewImageTool(
  modelSelection: ModelSelectionService,
  read: (input: ViewImageArgs, signal: AbortSignal) => Promise<{ mimeType: string; data: string }>,
) {
  return functionTool({
    name: "view_image",
    description: VIEW_IMAGE_DESCRIPTION,
    parameters: viewImageParameters,
    async execute(input, { abortSignal }) {
      if (!supportsImageInput(modelSelection.model)) {
        throw new Error("view_image is not allowed because you do not support image inputs");
      }
      return [ImageBlock.create({ ...(await read(input, abortSignal)), detail: "high" })];
    },
  });
}
