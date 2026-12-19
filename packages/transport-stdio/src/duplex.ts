import { Duplex, type Readable, type Writable } from "node:stream";

type Http2SocketShims = Duplex & {
  setTimeout?: (ms: number, cb?: () => void) => unknown;
  setNoDelay?: (noDelay?: boolean) => unknown;
  setKeepAlive?: (enable?: boolean, initialDelay?: number) => unknown;
  ref?: () => unknown;
  unref?: () => unknown;
};

export function attachHttp2Shims<T extends Duplex>(duplex: T): T {
  const target = duplex as Http2SocketShims;
  target.setTimeout ??= () => target;
  target.setNoDelay ??= () => target;
  target.setKeepAlive ??= () => target;
  target.ref ??= () => target;
  target.unref ??= () => target;
  return duplex;
}

export function createStdioDuplex(readable: Readable, writable: Writable): Duplex {
  // Node also accepts pairs of Node streams, which are missing from the type declaration.
  const pair = { readable, writable } as unknown as Parameters<typeof Duplex.from>[0];
  return attachHttp2Shims(Duplex.from(pair));
}
