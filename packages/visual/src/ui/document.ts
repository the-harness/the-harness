export interface VisualThemeSnapshot {
  readonly isDark: boolean;
  readonly css: string;
}

export function readVisualTheme(): VisualThemeSnapshot {
  const root = getComputedStyle(document.documentElement);
  const body = getComputedStyle(document.body);
  const isDark =
    document.documentElement.dataset.theme === "dark" ||
    root.colorScheme === "dark" ||
    document.documentElement.classList.contains("dark");

  const token = (name: string, fallback: string) => root.getPropertyValue(name).trim() || fallback;
  const bg = token("--bg", body.backgroundColor || (isDark ? "#1e1e1e" : "#ffffff"));
  const surface = token("--surface", isDark ? "#252526" : "#f6f8fa");
  const raised = token("--raised", surface);
  const code = token("--code", isDark ? "#2d2f34" : "#eef1f4");
  const hover = token("--hover", isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(0, 0, 0, 0.05)");
  const border = token("--border", isDark ? "#33363b" : "#e2e8f0");
  const fg = token("--fg", body.color || (isDark ? "#e2e8f0" : "#1a1a1a"));
  const mutedFg = token("--muted", isDark ? "#94a3b8" : "#64748b");
  const primary = token("--accent", isDark ? "#3794ff" : "#006ab1");
  const red = token("--red", isDark ? "#f48771" : "#ad0707");
  const input = token("--input", bg);
  const fontSans = token("--font-sans", body.fontFamily || "system-ui, -apple-system, sans-serif");
  const fontMono = token("--font-mono", "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace");

  const cssVars: Record<string, string> = {
    "--background": bg,
    "--foreground": fg,
    "--card": surface,
    "--card-foreground": fg,
    "--popover": raised,
    "--popover-foreground": fg,
    "--primary": primary,
    "--primary-foreground": "#ffffff",
    "--secondary": surface,
    "--secondary-foreground": fg,
    "--muted": code,
    "--muted-foreground": mutedFg,
    "--accent": hover,
    "--accent-foreground": fg,
    "--destructive": red,
    "--destructive-foreground": "#ffffff",
    "--border": border,
    "--input": input,
    "--ring": primary,
    "--radius": "0.5rem",
    "--font-sans": fontSans,
    "--font-mono": fontMono,
    "--chart-1": isDark ? "#61afef" : "#2563eb",
    "--chart-2": isDark ? "#98c379" : "#16a34a",
    "--chart-3": isDark ? "#e5c07b" : "#d97706",
    "--chart-4": isDark ? "#c678dd" : "#9333ea",
    "--chart-5": isDark ? "#e06c75" : "#dc2626",
  };

  const vars = Object.entries(cssVars)
    .map(([k, v]) => `${k}:${v};`)
    .join("");
  return { isDark, css: `:root{color-scheme:${isDark ? "dark" : "light"};${vars}}` };
}

const SVG_RAMPS: readonly [string, string, string, string, string, string, string][] = [
  ["gray", "#F1EFE8", "#5F5E5A", "#2C2C2A", "#444441", "#D3D1C7", "#F1EFE8"],
  ["blue", "#E6F1FB", "#185FA5", "#0C447C", "#0C447C", "#B5D4F4", "#E6F1FB"],
  ["teal", "#E1F5EE", "#0F6E56", "#085041", "#085041", "#9FE1CB", "#E1F5EE"],
  ["purple", "#EEEDFE", "#534AB7", "#3C3489", "#3C3489", "#CECBF6", "#EEEDFE"],
  ["green", "#EAF3DE", "#3B6D11", "#27500A", "#27500A", "#C0DD97", "#EAF3DE"],
  ["amber", "#FAEEDA", "#854F0B", "#633806", "#633806", "#FAC775", "#FAEEDA"],
  ["red", "#FCEBEB", "#A32D2D", "#791F1F", "#791F1F", "#F7C1C1", "#FCEBEB"],
  ["coral", "#FAECE7", "#993C1D", "#712B13", "#712B13", "#F5C4B3", "#FAECE7"],
  ["pink", "#FBEAF0", "#993556", "#72243E", "#72243E", "#F4C0D1", "#FBEAF0"],
];

const SVG_RAMP_CSS = SVG_RAMPS.flatMap(([c, lf, ls, lt, df, ds, dt]) => [
  `svg .c-${c} rect,svg .c-${c} circle,svg .c-${c} ellipse,svg rect.c-${c}{fill:${lf};stroke:${ls}}svg .c-${c} .th,svg .c-${c} .t{fill:${lt}}svg .c-${c} .ts{fill:${ls}}`,
  `[data-theme="dark"] svg .c-${c} rect,[data-theme="dark"] svg .c-${c} circle,[data-theme="dark"] svg .c-${c} ellipse,[data-theme="dark"] svg rect.c-${c}{fill:${df};stroke:${ds}}[data-theme="dark"] svg .c-${c} .th,[data-theme="dark"] svg .c-${c} .t{fill:${dt}}[data-theme="dark"] svg .c-${c} .ts{fill:${ds}}`,
]).join("\n");

const BASE_CSS = `
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;padding:0;background:var(--background);color:var(--foreground);font-family:var(--font-sans);font-size:14px;line-height:1.5;-webkit-font-smoothing:antialiased}
body{padding:16px}
button,input,select,textarea{font:inherit;color:inherit}
button{cursor:pointer;background:var(--secondary);color:var(--secondary-foreground);border:1px solid var(--border);border-radius:var(--radius);padding:6px 12px;transition:opacity .15s,border-color .15s}
button:hover{border-color:var(--primary)}
button.primary{background:var(--primary);color:var(--primary-foreground);border-color:var(--primary)}
input,select,textarea{background:var(--input);border:1px solid var(--border);border-radius:var(--radius);padding:6px 10px;outline:none}
input:focus,select:focus,textarea:focus{border-color:var(--ring)}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{padding:8px 10px;text-align:left;border-bottom:1px solid var(--border)}
th{font-weight:600;color:var(--muted-foreground)}
code,pre{font-family:var(--font-mono);font-size:12.5px}
.card{background:var(--card);color:var(--card-foreground);border:1px solid var(--border);border-radius:var(--radius);padding:14px}
.badge{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:12px;background:var(--secondary);color:var(--secondary-foreground);border:1px solid var(--border)}
.badge.primary{background:var(--primary);color:var(--primary-foreground);border-color:var(--primary)}
hr{border:none;border-top:1px solid var(--border);margin:12px 0}
svg .t{fill:var(--foreground);font-size:13px}
svg .th{fill:var(--foreground);font-size:13px;font-weight:600}
svg .ts{fill:var(--muted-foreground);font-size:11.5px}
svg .arr{stroke:var(--muted-foreground);stroke-width:1.5;fill:none}
${SVG_RAMP_CSS}
`;

function buildBridgeScript(channel: string): string {
  const serializedChannel = JSON.stringify(channel);
  return `(() => {
    const channel = ${serializedChannel};
    const send = (type, payload) => {
      try { parent.postMessage({ channel, type, ...payload }, "*"); } catch {}
    };

    window.addEventListener("message", (event) => {
      if (event.source !== parent || event.data?.channel !== channel) return;
      if (event.data.type === "theme") {
        const styleEl = document.getElementById("harness-visual-theme");
        if (styleEl && typeof event.data.css === "string") styleEl.textContent = event.data.css;
        document.documentElement.dataset.theme = event.data.isDark ? "dark" : "light";
      }
    });

    window.sendPrompt = (text) => {
      if (typeof text !== "string" || !text.trim()) return;
      if (navigator.userActivation && !navigator.userActivation.isActive) return;
      send("send-prompt", { text: text.trim() });
    };

    window.openLink = (url) => {
      if (typeof url !== "string") return;
      try {
        const parsed = new URL(url);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          send("open-link", { url: parsed.href });
        }
      } catch {}
    };

    const reportError = (message) => {
      if (!message) return;
      send("error", { message: String(message).slice(0, 2000) });
    };
    window.addEventListener("error", (event) => {
      const loc = event.filename ? " (" + event.lineno + ":" + event.colno + ")" : "";
      reportError((event.error?.stack || event.message || "Script error") + loc);
    });
    window.addEventListener("unhandledrejection", (event) => {
      const reason = event.reason;
      reportError(reason instanceof Error ? reason.stack || reason.message : String(reason));
    });
    const origError = console.error.bind(console);
    console.error = (...args) => {
      origError(...args);
      const msg = args.map((a) => (a instanceof Error ? a.stack || a.message : typeof a === "string" ? a : JSON.stringify(a))).join(" ");
      reportError(msg);
    };

    const reportSize = () => {
      const height = Math.ceil(Math.max(
        document.documentElement?.scrollHeight || 0,
        document.body?.scrollHeight || 0,
      ));
      if (height > 0) send("resize", { height });
    };

    window.addEventListener("DOMContentLoaded", () => {
      reportSize();
      if (typeof ResizeObserver === "function" && document.body) {
        new ResizeObserver(reportSize).observe(document.body);
      }
    }, { once: true });
    window.addEventListener("load", reportSize);
  })();`;
}

export function assembleVisualDocument(
  rawHtml: string,
  theme: VisualThemeSnapshot,
  channel: string,
): string {
  const isFullDocument = /<!doctype\s+html|<html[\s>]/i.test(rawHtml);
  const doc = new DOMParser().parseFromString(
    isFullDocument ? rawHtml : `<!DOCTYPE html><html><head></head><body>${rawHtml}</body></html>`,
    "text/html",
  );

  doc.documentElement.dataset.theme = theme.isDark ? "dark" : "light";

  const themeStyle = doc.createElement("style");
  themeStyle.id = "harness-visual-theme";
  themeStyle.textContent = theme.css;

  const baseStyle = doc.createElement("style");
  baseStyle.id = "harness-visual-base";
  baseStyle.textContent = BASE_CSS;

  const bridgeScript = doc.createElement("script");
  bridgeScript.textContent = buildBridgeScript(channel);

  doc.head.prepend(bridgeScript);
  doc.head.prepend(baseStyle);
  doc.head.prepend(themeStyle);

  return "<!DOCTYPE html>" + doc.documentElement.outerHTML;
}
