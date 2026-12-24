import { Chalk } from 'chalk';

export interface UxOptions {
  json?: boolean;
  isTTY?: boolean;
}

export interface Ux {
  title(text: string): string;
  success(text: string): string;
  error(text: string): string;
  warning(text: string): string;
  info(text: string): string;
  dim(text: string): string;
  bold(text: string): string;
  step(current: number, total: number, text: string): string;
  box(lines: readonly string[]): string;
  divider(width?: number): string;
  keyValue(key: string, value: string): string;
}

const SYMBOLS = {
  title: '◆',
  success: '✓',
  error: '✗',
  warning: '⚠',
  info: '◇',
  boxTopLeft: '┌',
  boxTopRight: '┐',
  boxBottomLeft: '└',
  boxBottomRight: '┘',
  boxHorizontal: '─',
  boxVertical: '│',
} as const;

const DEFAULT_DIVIDER_WIDTH = 60;
const KEY_VALUE_KEY_WIDTH = 20;

export function createUx(options: UxOptions = {}): Ux {
  const colors = options.isTTY === true && options.json !== true;
  const pen = new Chalk({ level: colors ? 1 : 0 });

  return {
    title: (text) =>
      colors ? `${pen.cyan.bold(SYMBOLS.title)} ${pen.cyan.bold(text)}` : text,
    success: (text) =>
      colors ? `${pen.green(SYMBOLS.success)} ${pen.green(text)}` : text,
    error: (text) =>
      colors ? `${pen.red(SYMBOLS.error)} ${pen.red(text)}` : text,
    warning: (text) =>
      colors ? `${pen.yellow(SYMBOLS.warning)} ${pen.yellow(text)}` : text,
    info: (text) => (colors ? `${pen.cyan(SYMBOLS.info)} ${text}` : text),
    dim: (text) => pen.dim(text),
    bold: (text) => pen.bold(text),
    step: (current, total, text) =>
      colors
        ? `${pen.dim(`[${current}/${total}]`)} ${text}`
        : `[${current}/${total}] ${text}`,
    box: (lines) => {
      if (!colors) return lines.join('\n');
      const width = Math.max(...lines.map((line) => line.length), 0) + 2;
      const top =
        SYMBOLS.boxTopLeft +
        SYMBOLS.boxHorizontal.repeat(width) +
        SYMBOLS.boxTopRight;
      const bottom =
        SYMBOLS.boxBottomLeft +
        SYMBOLS.boxHorizontal.repeat(width) +
        SYMBOLS.boxBottomRight;
      const body = lines
        .map(
          (line) =>
            `${SYMBOLS.boxVertical} ${line.padEnd(width - 1)}${SYMBOLS.boxVertical}`,
        )
        .join('\n');
      return `${top}\n${body}\n${bottom}`;
    },
    divider: (width = DEFAULT_DIVIDER_WIDTH) =>
      colors ? pen.dim(SYMBOLS.boxHorizontal.repeat(width)) : '',
    keyValue: (key, value) =>
      colors
        ? `${pen.dim(key.padEnd(KEY_VALUE_KEY_WIDTH))} ${pen.bold(value)}`
        : `${key}: ${value}`,
  };
}
