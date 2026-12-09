import {
  lineEnd,
  lineIndex,
  lineStarts,
  type CommentRange,
} from './comment-lines';
import { patchTargetText } from './comment-patch';
import { commentRanges, isPatchFile } from './comment-scanner';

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
  const patch = isPatchFile(path) ? patchTargetText(text) : undefined;
  const source = patch?.text ?? text;
  const starts = lineStarts(text);
  const blocks: CommentBlock[] = [];
  let previousPosition: { file: number; line: number } | undefined;
  for (const range of ranges) {
    const [startLine, endLine] = rangeLines(starts, range);
    const marker = lineMarker(source, starts, range);
    const comment = source.slice(range.start, range.end).replace(/\r$/, '');
    const rawLine = startLine - 1;
    const targetFile = patch?.targetFiles[rawLine];
    const targetLine = patch?.targetLines[rawLine];
    const position =
      patch === undefined
        ? { file: 0, line: startLine }
        : targetFile !== undefined && targetLine !== undefined
          ? { file: targetFile, line: targetLine }
          : undefined;
    const previous = blocks.at(-1);
    if (
      marker.length > 0 &&
      previous?.marker === marker &&
      position !== undefined &&
      previousPosition !== undefined &&
      position.file === previousPosition.file &&
      position.line === previousPosition.line + 1
    ) {
      previous.endLine = endLine;
      previous.comments += 1;
      previous.text += '\n' + comment;
      previousPosition = position;
      continue;
    }
    blocks.push({
      startLine,
      endLine,
      comments: 1,
      marker,
      text: comment,
    });
    previousPosition = position;
  }
  return blocks;
}
