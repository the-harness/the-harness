import {
  AudioBlock,
  DocumentBlock,
  ImageBlock,
  MediaBlock,
  TextBlock,
  ThinkingBlock,
  ToolCallBlock,
  VideoBlock,
  type ContentBlock,
} from "@harness/llm";
import {
  accumulateTextFeatures,
  addFeaturesInto,
  zeroFeatures,
  type TextFeatures,
} from "./features.ts";

const PATCH_SIZE = 14;
const DOWNSAMPLE_RATIO = 3;
const MAX_IMAGE_TOKENS = 1024;
const MIN_PIXELS = 544 * 544;
const CELL_SIZE = PATCH_SIZE * DOWNSAMPLE_RATIO;

function intDiv(value: number, divisor: number): number {
  return Math.floor(value / divisor);
}

function ceilDiv(value: number, divisor: number): number {
  return Math.floor((value + divisor - 1) / divisor);
}

function gridTokens(gridHeight: number, gridWidth: number): number {
  return gridHeight * (gridWidth + 1) + 2;
}

function gridCells(paddedLength: number): number {
  return ceilDiv(intDiv(paddedLength, PATCH_SIZE), DOWNSAMPLE_RATIO);
}

export function estimateImageTokens(width?: number, height?: number): number {
  if (
    width === undefined ||
    height === undefined ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return MAX_IMAGE_TOKENS;
  }
  let scaledWidth = width;
  let scaledHeight = height;
  const pixels = scaledWidth * scaledHeight;
  if (pixels < MIN_PIXELS) {
    const scale = Math.sqrt(MIN_PIXELS / pixels);
    scaledWidth = Math.trunc(scaledWidth * scale);
    scaledHeight = Math.trunc(scaledHeight * scale);
  }
  const paddedWidth = ceilDiv(scaledWidth, PATCH_SIZE) * PATCH_SIZE;
  const paddedHeight = ceilDiv(scaledHeight, PATCH_SIZE) * PATCH_SIZE;
  const direct = gridTokens(gridCells(paddedHeight), gridCells(paddedWidth));
  if (direct <= MAX_IMAGE_TOKENS) {
    return direct;
  }
  const aspect = scaledHeight / scaledWidth;
  const idealGridWidth = Math.sqrt((MAX_IMAGE_TOKENS - 2) / aspect + 0.25) - 0.5;
  const idealGridHeight = idealGridWidth * aspect;
  if (idealGridWidth < 1) {
    const solvedGridHeight = intDiv(MAX_IMAGE_TOKENS - 2, 2);
    return gridTokens(gridCells(solvedGridHeight * CELL_SIZE), gridCells(CELL_SIZE));
  }
  if (idealGridHeight < 1) {
    const solvedGridWidth = intDiv(MAX_IMAGE_TOKENS - 2, 1) - 1;
    return gridTokens(gridCells(CELL_SIZE), gridCells(solvedGridWidth * CELL_SIZE));
  }
  const solvedGridWidth = Math.trunc(idealGridWidth);
  const solvedGridHeight = Math.trunc(idealGridHeight);
  const scale = Math.min(
    (solvedGridWidth * CELL_SIZE) / scaledWidth,
    (solvedGridHeight * CELL_SIZE) / scaledHeight,
  );
  const bestWidth = Math.trunc((scaledWidth * scale) / PATCH_SIZE) * PATCH_SIZE;
  const bestHeight = Math.trunc((scaledHeight * scale) / PATCH_SIZE) * PATCH_SIZE;
  return Math.min(MAX_IMAGE_TOKENS, gridTokens(gridCells(bestHeight), gridCells(bestWidth)));
}

function estimateMediaBlockTokens(block: MediaBlock): number {
  if (block instanceof ImageBlock) {
    return estimateImageTokens(block.width, block.height);
  }
  if (block instanceof VideoBlock) {
    return block.durationMs !== undefined && block.durationMs > 0
      ? Math.ceil((block.durationMs / 1_000) * 256)
      : 2_048;
  }
  if (block instanceof AudioBlock) {
    return block.durationMs !== undefined && block.durationMs > 0
      ? Math.ceil((block.durationMs / 1_000) * 50)
      : 512;
  }
  if (block instanceof DocumentBlock) {
    return block.pageCount !== undefined && block.pageCount > 0
      ? block.pageCount * 1_024
      : 1_024;
  }
  return 0;
}

export interface ExtractedContent {
  readonly textFeatures: TextFeatures;
  readonly mediaTokens: number;
  readonly hasMedia: boolean;
}

const blockCache = new WeakMap<ContentBlock, ExtractedContent>();

function extractBlock(block: ContentBlock): ExtractedContent {
  let cached = blockCache.get(block);
  if (cached !== undefined) return cached;

  const textFeatures = zeroFeatures();
  let mediaTokens = 0;
  let hasMedia = false;

  if (block instanceof TextBlock) {
    if (block.text.length > 0) accumulateTextFeatures(textFeatures, block.text);
  } else if (block instanceof ThinkingBlock) {
    if (block.thinking.length > 0) accumulateTextFeatures(textFeatures, block.thinking);
  } else if (block instanceof ToolCallBlock) {
    if (block.name.length > 0) accumulateTextFeatures(textFeatures, block.name);
    if (block.arguments.length > 0) accumulateTextFeatures(textFeatures, block.arguments);
    textFeatures[7] = textFeatures[7]! + 2;
  } else if (block instanceof MediaBlock) {
    hasMedia = true;
    mediaTokens = estimateMediaBlockTokens(block);
  }

  cached = { textFeatures, mediaTokens, hasMedia };
  blockCache.set(block, cached);
  return cached;
}

export function extractContent(content: readonly ContentBlock[]): ExtractedContent {
  if (content.length === 1) {
    return extractBlock(content[0]!);
  }
  const textFeatures = zeroFeatures();
  let mediaTokens = 0;
  let hasMedia = false;

  for (const block of content) {
    const part = extractBlock(block);
    addFeaturesInto(textFeatures, part.textFeatures);
    mediaTokens += part.mediaTokens;
    if (part.hasMedia) hasMedia = true;
  }

  return { textFeatures, mediaTokens, hasMedia };
}
