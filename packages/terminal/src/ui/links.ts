import type { IBufferCellPosition, ILink, Terminal } from "@xterm/xterm";

export interface TerminalLink {
  readonly startIndex: number;
  readonly length: number;
  readonly tooltip?: string;
  activate(): void;
}

export type TerminalLinkSource = (
  terminalId: string,
  line: string,
  signal: AbortSignal,
) => Promise<readonly TerminalLink[]>;

function readLine(terminal: Terminal, row: number) {
  const buffer = terminal.buffer.active;
  let start = row - 1;
  while (start > 0 && buffer.getLine(start)?.isWrapped) start--;
  const positions: (IBufferCellPosition & { width: number })[] = [];
  const cell = buffer.getNullCell();
  let text = "";
  for (let y = start; ; y++) {
    const line = buffer.getLine(y);
    if (!line) break;
    const part = line.translateToString(true, 0, terminal.cols);
    if (text.length + part.length > 2000) return undefined;
    const end = positions.length + part.length;
    for (let x = 0; x < terminal.cols && positions.length < end; x++) {
      const value = line.getCell(x, cell);
      const width = value?.getWidth() ?? 0;
      if (!width) continue;
      const position = { x: x + 1, y: y + 1, width };
      const units = Math.min(value?.getChars().length || 1, end - positions.length);
      for (let i = 0; i < units; i++) positions.push(position);
    }
    text += part;
    if (!buffer.getLine(y + 1)?.isWrapped) break;
  }
  return { text, positions, start, buffer: buffer.type, cols: terminal.cols };
}

export function registerTerminalLinks(
  terminal: Terminal,
  provide: (line: string, signal: AbortSignal) => Promise<readonly TerminalLink[]>,
) {
  const useMeta = /Mac/.test(navigator.platform);
  const modifier = useMeta ? "Cmd" : "Ctrl";
  let request: AbortController | undefined;

  function cancel() {
    request?.abort();
    request = undefined;
    terminal.element?.removeAttribute("title");
  }

  const registration = terminal.registerLinkProvider({
    provideLinks(row, callback) {
      cancel();
      const line = readLine(terminal, row);
      if (!line?.text) {
        callback(undefined);
        return;
      }
      const controller = new AbortController();
      request = controller;
      const current = () => {
        if (controller.signal.aborted) return false;
        const now = readLine(terminal, row);
        return (
          now?.text === line.text &&
          now.start === line.start &&
          now.cols === line.cols &&
          now.buffer === line.buffer
        );
      };
      void provide(line.text, controller.signal).then(
        (results) => {
          if (controller.signal.aborted) return;
          if (!current()) {
            callback(undefined);
            return;
          }
          const links: ILink[] = [];
          for (const link of results) {
            const start = line.positions[link.startIndex];
            const end = line.positions[link.startIndex + link.length - 1];
            if (!start || !end || link.length < 1) continue;
            if (row < start.y || row > end.y) continue;
            links.push({
              text: line.text.slice(link.startIndex, link.startIndex + link.length),
              range: {
                start: { x: start.x, y: start.y },
                end: { x: end.x + end.width - 1, y: end.y },
              },
              activate(event) {
                if ((useMeta ? event.metaKey : event.ctrlKey) && current()) link.activate();
              },
              hover() {
                if (current()) {
                  const hint = `${modifier}+Click to follow link`;
                  terminal.element?.setAttribute(
                    "title",
                    link.tooltip ? `${link.tooltip} (${hint})` : hint,
                  );
                }
              },
              leave() {
                terminal.element?.removeAttribute("title");
              },
            });
          }
          callback(links.length ? links : undefined);
        },
        () => {
          if (!controller.signal.aborted) callback(undefined);
        },
      );
    },
  });
  return {
    cancel,
    dispose() {
      cancel();
      registration.dispose();
    },
  };
}
