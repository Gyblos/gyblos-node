import assert from 'node:assert/strict';
import test from 'node:test';

import { commentBlocks } from './comment-blocks';
import { logicalBlockReport } from './comments-cli';

void test('logical blocks group contiguous full-line comments by marker', () => {
  const text =
    '// one\n// two\n\n// separate\ncode(); // inline\n// after\n/* block */\n';
  const blocks = commentBlocks(text, 'example.ts');
  assert.deepEqual(
    blocks.map(({ startLine, endLine, comments }) => ({
      startLine,
      endLine,
      comments,
    })),
    [
      { startLine: 1, endLine: 2, comments: 2 },
      { startLine: 4, endLine: 4, comments: 1 },
      { startLine: 5, endLine: 5, comments: 1 },
      { startLine: 6, endLine: 6, comments: 1 },
      { startLine: 7, endLine: 7, comments: 1 },
    ],
  );
  assert.equal(blocks[0]?.text, '// one\n// two');
});

void test('logical blocks keep markers and heredoc payloads separate', () => {
  const text = '# one\n# two\ncat <<EOF\n# payload\nEOF\n# actual\n# next\n';
  const blocks = commentBlocks(text, 'example.sh');
  assert.deepEqual(
    blocks.map(({ startLine, endLine, comments, marker }) => ({
      startLine,
      endLine,
      comments,
      marker,
    })),
    [
      { startLine: 1, endLine: 2, comments: 2, marker: '#' },
      { startLine: 6, endLine: 7, comments: 2, marker: '#' },
    ],
  );
});

void test('logical blocks group the same SQL line marker', () => {
  const blocks = commentBlocks('-- one\n-- two\n', 'example.sql');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.comments, 2);
  assert.equal(blocks[0]?.marker, '--');
});

void test('logical blocks do not merge different line markers', () => {
  const text = '// one\n# two\n-- three\n';
  let start = 0;
  const ranges = text
    .trimEnd()
    .split('\n')
    .map((line) => {
      const range = { start, end: start + line.length };
      start += line.length + 1;
      return range;
    });
  const blocks = commentBlocks(text, 'example.ts', ranges);
  assert.equal(blocks.length, 3);
  assert.deepEqual(
    blocks.map(({ marker }) => marker),
    ['//', '#', '--'],
  );
});

void test('logical blocks use the target text inside dependency patches', () => {
  const text = '@@ -1 +1,3 @@\n+// one\n+// two\n+const x = 1;\n';
  for (const path of ['x.patch', 'x.PATCH', 'x.patch.preview']) {
    const blocks = commentBlocks(text, path);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0]?.comments, 2);
    assert.equal(blocks[0]?.text, '// one\n// two');
  }
});

void test('logical blocks group patch comments by target-file adjacency', () => {
  const adjacent = '@@ -1,2 +1,2 @@\n+// one\n-const old = 1;\n+// two\n';
  assert.equal(commentBlocks(adjacent, 'x.patch').length, 1);
  const separated = '@@ -1,2 +1,3 @@\n+// one\n const x = 1;\n+// two\n';
  assert.equal(commentBlocks(separated, 'x.patch').length, 2);
  const hunks = '@@ -1 +1 @@\n+// one\n@@ -10 +10 @@\n+// two\n';
  assert.equal(commentBlocks(hunks, 'x.patch').length, 2);
  const files =
    'diff --git a/a.js b/a.js\n@@ -1 +1 @@\n+// one\ndiff --git a/b.js b/b.js\n@@ -1 +1 @@\n+// two\n';
  assert.equal(commentBlocks(files, 'x.patch').length, 2);
});

void test('logical block reports distinguish scanner comments from blocks', () => {
  const report = logicalBlockReport(
    new Map([
      [
        'example.ts',
        {
          comments: 2,
          lines: 2,
          blocks: [
            {
              startLine: 1,
              endLine: 2,
              comments: 2,
              marker: '//',
              text: '// one\n// two',
            },
          ],
        },
      ],
      ['empty.ts', { comments: 0, lines: 0, blocks: [] }],
    ]),
  );
  assert.equal(report.scannedFiles, 2);
  assert.equal(report.filesWithComments, 1);
  assert.equal(report.scannerComments, 2);
  assert.equal(report.logicalBlocks, 1);
  assert.deepEqual(
    report.files.map(({ path, logicalBlocks }) => ({ path, logicalBlocks })),
    [{ path: 'example.ts', logicalBlocks: 1 }],
  );
});
