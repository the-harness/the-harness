export {
  defineStreamContract,
  stream,
  type StreamApiClient,
  type StreamChannel,
  type StreamClient,
  type StreamContract,
  type StreamEndpoints,
} from "./contract.ts";
export { StreamServerService, type StreamContext, type StreamHandlers } from "./server.ts";
export { StreamClientService } from "./service.ts";

export async function* pushStream<T>(
  producer: (push: (chunk: T) => void) => Promise<void>,
): AsyncIterable<T> {
  const queue: T[] = [];
  let notify: (() => void) | undefined;
  let finished = false;
  let failure: unknown;

  const wake = () => {
    notify?.();
    notify = undefined;
  };

  void producer((chunk) => {
    queue.push(chunk);
    wake();
  }).then(
    () => {
      finished = true;
      wake();
    },
    (err) => {
      failure = err;
      finished = true;
      wake();
    },
  );

  while (!finished || queue.length > 0) {
    if (queue.length > 0) {
      yield queue.shift()!;
    } else {
      await new Promise<void>((resolve) => {
        notify = resolve;
      });
    }
  }
  if (failure !== undefined) throw failure;
}
