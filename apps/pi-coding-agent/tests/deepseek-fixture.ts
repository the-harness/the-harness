export function deepSeekFixtureEnv(origin: string) {
  const sdk = import.meta.resolve("@earendil-works/pi-coding-agent");
  const dispatcher = new URL("core/http-dispatcher.js", sdk);
  const source = `
    import ${JSON.stringify(dispatcher.href)};
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      if (typeof input !== "string" && !(input instanceof URL)) {
        return originalFetch(input, init);
      }
      const url = new URL(input);
      if (url.origin !== "https://api.deepseek.com") return originalFetch(input, init);
      return originalFetch(new URL(url.pathname + url.search, ${JSON.stringify(origin)}), init);
    };
  `;
  return {
    DEEPSEEK_API_KEY: "local-only",
    PI_OFFLINE: "1",
    no_proxy: [process.env.no_proxy ?? process.env.NO_PROXY, "127.0.0.1"].filter(Boolean).join(","),
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=data:text/javascript,${encodeURIComponent(source)}`]
      .filter(Boolean)
      .join(" "),
  };
}
