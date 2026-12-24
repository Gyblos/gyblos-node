import { styleText } from 'node:util';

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

type Format = Parameters<typeof styleText>[0];

export function createUx(options: UxOptions = {}): Ux {
  const colors = options.isTTY === true && options.json !== true;
  const paint = (format: Format, text: string): string =>
    styleText(format, text, { validateStream: false });

  return {
    title: (text) =>
      colors
        ? `${paint(['bold', 'cyan'], SYMBOLS.title)} ${paint(['bold', 'cyan'], text)}`
        : text,
    success: (text) =>
      colors
        ? `${paint('green', SYMBOLS.success)} ${paint('green', text)}`
        : text,
    error: (text) =>
      colors ? `${paint('red', SYMBOLS.error)} ${paint('red', text)}` : text,
    warning: (text) =>
      colors
        ? `${paint('yellow', SYMBOLS.warning)} ${paint('yellow', text)}`
        : text,
    info: (text) => (colors ? `${paint('cyan', SYMBOLS.info)} ${text}` : text),
    dim: (text) => (colors ? paint('dim', text) : text),
    bold: (text) => (colors ? paint('bold', text) : text),
    step: (current, total, text) =>
      colors
        ? `${paint('dim', `[${current}/${total}]`)} ${text}`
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
      colors ? paint('dim', SYMBOLS.boxHorizontal.repeat(width)) : '',
    keyValue: (key, value) =>
      colors
        ? `${paint('dim', key.padEnd(KEY_VALUE_KEY_WIDTH))} ${paint('bold', value)}`
        : `${key}: ${value}`,
  };
}
