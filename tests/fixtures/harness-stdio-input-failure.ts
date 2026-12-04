import assert from "node:assert/strict";
import { StdioHarnessService } from "../../packages/harness-stdio/src/index.ts";

const closeInput = `
  IFS= read -r frame
  exec 0<&-
  exec "$1" --input-type=module -e "$2" "$frame"
`;
const reply = `
  const { id, path } = JSON.parse(process.argv[1]);
  process.stdout.write(JSON.stringify({
    type: "response", id, ok: true, result: { path, pid: process.pid },
  }) + "\\n");
  setTimeout(() => {}, 2_000);
`;
const service = new StdioHarnessService({
  meta: { harnessId: "stdin-worker", name: "Stdin Worker", kind: "worker" },
  command: "/bin/sh",
  args: ["-c", closeInput, "stdin-worker", process.execPath, reply],
});

try {
  const runtime = await service.resolveRuntime();
  const first = (await runtime.handleCall([], "first", null, new AbortController().signal)) as {
    path: string;
    pid: number;
  };
  assert.equal(first.path, "/rpc/first");
  console.log("initial worker replied");

  const rpc = runtime.handleCall([], "closed", null, new AbortController().signal);
  const stream = runtime.handleStream([], "/closed", null, new AbortController().signal);
  await Promise.all([
    assert.rejects(rpc, { code: "EPIPE" }),
    assert.rejects(stream[Symbol.asyncIterator]().next(), { code: "EPIPE" }),
  ]);
  console.log("request and stream rejected");

  const recovered = (await runtime.handleCall(
    [],
    "recovered",
    null,
    new AbortController().signal,
  )) as {
    path: string;
    pid: number;
  };
  assert.equal(recovered.path, "/rpc/recovered");
  assert.notEqual(recovered.pid, first.pid);
  console.log("replacement worker replied");
} finally {
  service.dispose();
}
