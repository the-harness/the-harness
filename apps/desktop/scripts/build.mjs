import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../../../", import.meta.url));
const packageManager = process.env.npm_execpath;
if (!packageManager) throw new Error("Run this script through pnpm so npm_execpath is available");
const args = ["--filter", "web", "build"];
if (packageManager.endsWith(".exe")) await exec(packageManager, args, { cwd: root });
else await exec(process.execPath, [packageManager, ...args], { cwd: root });
