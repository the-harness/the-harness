import { OsFsPath, type FsExecutorId } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import type { FilePickerListing } from "./file-picker-contract.ts";
import type { NodeFilePickerListing } from "./node-file-picker-contract.ts";

export {
  createNodeFilePickerDirectory,
  listNodeFilePickerDirectory,
  resolveNodeFilePickerSavePath,
} from "./node-file-picker.ts";

export function stampFilePickerPath(
  nativePath: string,
  harnessId: HarnessId,
  executorId?: FsExecutorId,
): OsFsPath {
  return OsFsPath.create({
    harnessId,
    ...(executorId !== undefined ? { executorId } : {}),
    path: nativePath,
  });
}

export function stampFilePickerListing(
  listing: NodeFilePickerListing,
  harnessId: HarnessId,
  executorId?: FsExecutorId,
): FilePickerListing {
  const toPath = (nativePath: string) =>
    stampFilePickerPath(nativePath, harnessId, executorId);
  return {
    path: toPath(listing.path),
    parent: listing.parent !== null ? toPath(listing.parent) : null,
    home: toPath(listing.home),
    separator: listing.separator,
    entries: listing.entries.map((entry) => ({
      name: entry.name,
      path: toPath(entry.path),
      type: entry.type,
      hidden: entry.hidden,
    })),
    truncated: listing.truncated,
  };
}
