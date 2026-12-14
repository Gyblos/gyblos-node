const FENCE = /^\s*```/;
const DELIMITER_LINE = /^[\s|:-]*$/;
const DELIMITER_CELL = /^:?-+:?$/;
const UNFINISHED_MARKERS = ['**', '~~', '`'] as const;

function isBreak(line: string) {
  return line.trim() === '' || FENCE.test(line);
}

function cells(line: string) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isDelimiterRow(line: string, columns: number) {
  const parts = cells(line);
  return (
    parts.length === columns && parts.every((part) => DELIMITER_CELL.test(part))
  );
}

function withoutOpenTable(lines: string[]) {
  const start = lines.map(isBreak).lastIndexOf(true) + 1;
  const [header, delimiter, ...rest] = lines.slice(start);
  if (header === undefined || !header.includes('|') || rest.length > 0)
    return lines;
  if (
    delimiter === undefined ||
    (DELIMITER_LINE.test(delimiter) &&
      !isDelimiterRow(delimiter, cells(header).length))
  )
    return lines.slice(0, start);
  return lines;
}

function unfinishedStart(line: string) {
  let start = line.length;
  for (const marker of UNFINISHED_MARKERS) {
    const at = line.lastIndexOf(marker);
    if (at >= 0 && line.split(marker).length % 2 === 0)
      start = Math.min(start, at);
  }
  const open = line.lastIndexOf('[');
  if (
    open >= 0 &&
    (!line.includes(']', open) ||
      (line.includes('](', open) && !line.includes(')', open)))
  )
    start = Math.min(start, open);
  return start;
}

export function stabilizeStreamingMarkdown(text: string) {
  const lines = text.split('\n');
  if (lines.filter((line) => FENCE.test(line)).length % 2 === 1) return text;
  const kept = withoutOpenTable(lines);
  const tail = kept.at(-1);
  if (tail === undefined || FENCE.test(tail)) return kept.join('\n');
  return [...kept.slice(0, -1), tail.slice(0, unfinishedStart(tail))].join(
    '\n',
  );
}
