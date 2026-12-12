import type { FileOperations } from "@earendil-works/pi-coding-agent";

const sdk = import.meta.resolve("@earendil-works/pi-coding-agent");
export const { computeFileLists, formatFileOperations } = (await import(
  new URL("core/compaction/utils.js", sdk).href
)) as {
  computeFileLists(fileOps: FileOperations): { readFiles: string[]; modifiedFiles: string[] };
  formatFileOperations(readFiles: string[], modifiedFiles: string[]): string;
};
