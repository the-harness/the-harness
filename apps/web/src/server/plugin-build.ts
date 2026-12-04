import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isSharedPluginSpecifier } from "../../plugin-imports.ts";

const IMPORTMAP_RE = /<script\s+type=["']importmap["']>([\s\S]*?)<\/script>/i;

function parseImportMapSpecifiers(html: string): string[] {
  const match = IMPORTMAP_RE.exec(html);
  if (!match?.[1]) throw new Error("Missing importmap in built index.html.");
  const parsed = JSON.parse(match[1]) as { imports?: Record<string, string> };
  return Object.keys(parsed.imports ?? {});
}

export async function createBuiltWebEntryLoader(distDir: string): Promise<(path: string) => Promise<string>> {
  const html = await readFile(join(distDir, "index.html"), "utf8");
  const external = parseImportMapSpecifiers(html);
  return (entry) => bundleWebPluginEntry(entry, external);
}

export async function bundleWebPluginEntry(
  entry: string,
  external: string[] | ((id: string) => boolean) = isSharedPluginSpecifier,
): Promise<string> {
  const { build } = await import("vite-plus");
  const result = await build({
    root: dirname(entry),
    configFile: false,
    envDir: false,
    publicDir: false,
    logLevel: "silent",
    build: {
      target: "es2024",
      write: false,
      lib: { entry, formats: ["es"] },
      rolldownOptions: {
        external,
        output: { codeSplitting: false },
      },
    },
  });
  const bundle = Array.isArray(result) ? result[0] : result;
  const output = bundle && "output" in bundle ? bundle.output : [];
  const [chunk] = output;
  if (output.length !== 1 || chunk?.type !== "chunk") {
    throw new Error("The Web plugin must build to one JavaScript module.");
  }
  if (!chunk.exports.includes("setup")) {
    throw new Error("Export a setup function from the web entry.");
  }
  return chunk.code;
}
