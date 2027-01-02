---
name: visualize
description: "Render interactive HTML/SVG charts, diagrams, and dashboards inline in chat. MUST USE whenever the user asks to visualize, chart, plot, graph, diagram, or explain data/architecture/flows visually — load before answering instead of drawing ASCII/text charts."
---

# Visualize

Render interactive HTML/SVG visualizations inline in your Markdown reply with `<Visual>`.

## Usage

- **File-backed (preferred for complex/editable visuals)**: Write `.harness/visuals/<slug>.html`, then emit `<Visual path=".harness/visuals/<slug>.html" />` (edit and re-emit to update).
- **Inline (quick one-offs)**: `<Visual>...</Visual>`.
- Keep explanations in prose outside `<Visual>`. Use Markdown tables for plain tables.

## HTML & Layout

- Write a self-contained **HTML fragment** (no `<!DOCTYPE>`, `<html>`, `<head>`, `<body>`), with optional `<title>` and inline data (< 2 MiB).
- Never use `position: fixed` or `100vh` (the iframe auto-sizes `140–680px` to in-flow height).
- Use a 4px spacing grid (`8/12/16px`). For side-by-side panels: `display: flex; gap: 16px; align-items: stretch` (`flex: 1; min-width: 0`).

## Theme & Styling

Both light and dark themes are supported — never hardcode white/black colors.

- **Tokens**: `--background`, `--foreground`, `--card`, `--muted`, `--muted-foreground`, `--primary`/`--primary-foreground`, `--secondary`/`--secondary-foreground`, `--accent`, `--destructive`, `--border`, `--input`, `--ring`, `--radius`, `--chart-1..5`, `--font-sans`, `--font-mono`.
- **Pre-styled**: `button`, `button.primary`, `input`, `select`, `textarea`, `table`, `code`, `pre`, `.card`, `.badge`, `.badge.primary`, `hr`. Always pair `--primary`/`--secondary`/`--destructive` with its `-foreground` token.
- **JS theming**: Check `document.documentElement.dataset.theme === "dark"` or `getComputedStyle(document.documentElement)`.

## Diagrams & Charts

- **SVG**: Keep diagrams focused (≤5 nodes, ≤3 ramps). Use auto-themed `<g class="c-{gray,blue,teal,purple,green,amber,red,coral,pink}">` with `th` (title), `ts` (subtitle), `t` (body), and `arr` (connector); center labels with `dominant-baseline="central"`.
- **Charts & Mermaid (HTTPS CDNs allowed)**: Wrap `<canvas>` in `<div style="position:relative;width:100%;height:300px">` and init on `onload` (with `if (window.Chart) init();` fallback).

## Bridge

- `window.sendPrompt(text)` — send a follow-up prompt (requires a user click/gesture).
- `window.openLink(url)` — open an `http:`/`https:` URL in a new tab.
