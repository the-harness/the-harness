export function parseServerPort(value) {
  if (!/^\s*\d+\s*$/.test(value)) return undefined;
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : undefined;
}

export function getServerPort(url) {
  const port = Number(new URL(url).port);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`Invalid Harness server URL: ${url}`);
  }
  return port;
}
