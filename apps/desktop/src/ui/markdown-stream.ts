const FENCE = /^\s*(?:```|~~~)/;
const DELIMITER_LINE = /^[\s|:-]*$/;
const DELIMITER_CELL = /^:?-+:?$/;
const UNFINISHED_MARKERS = ['**', '~~', '`'] as const;
const FENCE_MARKER = /^(?:`{3,}|~{3,})/;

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

function isHeaderCandidate(line: string) {
  const trimmed = line.trim();
  return trimmed.startsWith('|') || trimmed.endsWith('|');
}

function opensTable(header: string | undefined, delimiter: string) {
  return (
    header !== undefined &&
    isHeaderCandidate(header) &&
    isDelimiterRow(delimiter, cells(header).length)
  );
}

function withoutOpenTable(lines: string[]) {
  const body = lines.at(-1) === '' ? lines.slice(0, -1) : lines;
  const start = body.map(isBreak).lastIndexOf(true) + 1;
  const block = body.slice(start);
  if (
    block.some((line, index) => index > 0 && opensTable(block[index - 1], line))
  )
    return lines;
  const last = block.at(-1);
  const before = block.slice(0, -1).at(-1);
  if (last === undefined) return lines;
  if (
    before !== undefined &&
    isHeaderCandidate(before) &&
    DELIMITER_LINE.test(last)
  )
    return [...body.slice(0, -1).slice(0, -1), ''];
  if (isHeaderCandidate(last)) return [...body.slice(0, -1), ''];
  return lines;
}

function hasOpenFence(lines: string[]) {
  let open = '';
  for (const line of lines) {
    const trimmed = line.trimStart();
    const marker = FENCE_MARKER.exec(trimmed)?.[0] ?? '';
    if (marker === '') continue;
    if (open === '') open = marker;
    else if (
      marker[0] === open[0] &&
      marker.length >= open.length &&
      trimmed.slice(marker.length).trim() === ''
    )
      open = '';
  }
  return open !== '';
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
  const lines = text.split(/\r\n|\r|\n/);
  if (hasOpenFence(lines)) return text;
  const kept = withoutOpenTable(lines);
  const tail = kept.at(-1);
  if (tail === undefined || FENCE.test(tail)) return kept.join('\n');
  return [...kept.slice(0, -1), tail.slice(0, unfinishedStart(tail))].join(
    '\n',
  );
}
