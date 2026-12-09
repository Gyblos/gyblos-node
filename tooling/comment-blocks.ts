import {
  lineEnd,
  lineIndex,
  lineStarts,
  type CommentRange,
} from './comment-lines';
import { patchTargetText } from './comment-patch';
import { commentRanges } from './comment-scanner';

export type CommentBlock = {
  startLine: number;
  endLine: number;
  comments: number;
  marker: string;
  text: string;
};

const LINE_MARKERS = ['//', '#', '--'];

function lineMarker(
  text: string,
  starts: number[],
  range: CommentRange,
): string {
  const line = lineIndex(starts, range.start);
  const lineStart = starts[line] ?? 0;
  if (!/^[ \t]*$/.test(text.slice(lineStart, range.start))) return '';
  if (range.end > lineEnd(text, range.start)) return '';
  return (
    LINE_MARKERS.find((marker) => text.startsWith(marker, range.start)) ?? ''
  );
}

function rangeLines(starts: number[], range: CommentRange): [number, number] {
  const last = Math.max(range.start, range.end - 1);
  return [lineIndex(starts, range.start) + 1, lineIndex(starts, last) + 1];
}

export function commentBlocks(
  text: string,
  path: string,
  ranges = commentRanges(text, path),
): CommentBlock[] {
  const source = path.endsWith('.patch') ? patchTargetText(text).text : text;
  const starts = lineStarts(text);
  const blocks: CommentBlock[] = [];
  for (const range of ranges) {
    const [startLine, endLine] = rangeLines(starts, range);
    const marker = lineMarker(source, starts, range);
    const comment = source.slice(range.start, range.end).replace(/\r$/, '');
    const previous = blocks.at(-1);
    if (
      marker.length > 0 &&
      previous?.marker === marker &&
      startLine === previous.endLine + 1
    ) {
      previous.endLine = endLine;
      previous.comments += 1;
      previous.text += '\n' + comment;
      continue;
    }
    blocks.push({
      startLine,
      endLine,
      comments: 1,
      marker,
      text: comment,
    });
  }
  return blocks;
}
