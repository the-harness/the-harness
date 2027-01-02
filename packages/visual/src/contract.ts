import { defineRpcContract, rpc } from "@harness/rpc";
import { z } from "zod";

export const VisualDocumentSchema = z.object({
  path: z.string(),
  title: z.string(),
  html: z.string(),
});

export type VisualDocument = Readonly<z.infer<typeof VisualDocumentSchema>>;

export function extractVisualTitle(html: string, fallback = "Visualization"): string {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const raw = match?.[1]?.replace(/\s+/g, " ").trim();
  return raw || fallback;
}

export const VisualRpcContract = defineRpcContract("visual", {
  readFile: rpc.call(z.object({ path: z.string() }), VisualDocumentSchema),
});
