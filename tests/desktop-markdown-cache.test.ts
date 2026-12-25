import assert from 'node:assert/strict';
import test from 'node:test';

import { cachedMarkdownRender } from '@gyblos/desktop/markdown-cache';

void test('completed markdown is rendered once for a stable source', () => {
  let renders = 0;
  const create = (source: string) => {
    renders++;
    return `rendered:${source}`;
  };
  const first = cachedMarkdownRender(
    'completed-cache-regression',
    false,
    create,
  );
  const second = cachedMarkdownRender(
    'completed-cache-regression',
    false,
    create,
  );
  assert.equal(first, 'rendered:completed-cache-regression');
  assert.equal(second, first);
  assert.equal(renders, 1);
});

void test('streaming markdown is not retained across transient chunks', () => {
  let renders = 0;
  const create = (source: string) => {
    renders++;
    return `rendered:${source}`;
  };
  assert.equal(
    cachedMarkdownRender('streaming-cache-regression', true, create),
    'rendered:streaming-cache-regression',
  );
  assert.equal(
    cachedMarkdownRender('streaming-cache-regression', true, create),
    'rendered:streaming-cache-regression',
  );
  assert.equal(renders, 2);
});

void test('a markdown render failure is not cached', () => {
  let renders = 0;
  const create = () => {
    renders++;
    throw new Error('synthetic parse failure');
  };
  assert.throws(() =>
    cachedMarkdownRender('failing-cache-regression', false, create),
  );
  assert.throws(() =>
    cachedMarkdownRender('failing-cache-regression', false, create),
  );
  assert.equal(renders, 2);
});
