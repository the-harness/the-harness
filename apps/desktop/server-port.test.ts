import { describe, expect, it } from "vite-plus/test";
import { getServerPort, parseServerPort } from "./server-port.mjs";

describe("desktop server port persistence", () => {
  it("loads only valid saved ports", () => {
    expect(parseServerPort("43127\n")).toBe(43127);
    expect(parseServerPort("")).toBeUndefined();
    expect(parseServerPort("0")).toBeUndefined();
    expect(parseServerPort("65536")).toBeUndefined();
    expect(parseServerPort("not-a-port")).toBeUndefined();
  });

  it("extracts the port from the started server URL", () => {
    expect(getServerPort("http://127.0.0.1:43127")).toBe(43127);
  });

  it("rejects URLs without a valid explicit port", () => {
    expect(() => getServerPort("http://127.0.0.1")).toThrow("Invalid Harness server URL");
  });
});
