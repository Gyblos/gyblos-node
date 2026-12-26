import assert from 'node:assert/strict';
import test from 'node:test';

import { cachedMarkdownRender } from '@gyblos/desktop/markdown-cache';
import { MessageText } from '@gyblos/desktop/message-text';

import { renderMarkup } from './support/desktop-markup';

void test('completed markdown is rendered once for a stable message identity and source', () => {
  const key = {};
  let renders = 0;
  const create = (source: string) => {
    renders++;
    return `rendered:${source}`;
  };
  const first = cachedMarkdownRender(
    key,
    'completed-cache-regression',
    false,
    create,
  );
  const second = cachedMarkdownRender(
    key,
    'completed-cache-regression',
    false,
    create,
  );
  assert.equal(first, 'rendered:completed-cache-regression');
  assert.equal(second, first);
  assert.equal(renders, 1);
});

void test('a changed message identity or source renders again', () => {
  const key = {};
  let renders = 0;
  const create = (source: string) => {
    renders++;
    return `rendered:${source}`;
  };
  assert.equal(
    cachedMarkdownRender(key, 'unchanged-cache-regression', false, create),
    'rendered:unchanged-cache-regression',
  );
  assert.equal(
    cachedMarkdownRender(key, 'changed-cache-regression', false, create),
    'rendered:changed-cache-regression',
  );
  assert.equal(
    cachedMarkdownRender({}, 'unchanged-cache-regression', false, create),
    'rendered:unchanged-cache-regression',
  );
  assert.equal(renders, 3);
});

void test('cached markdown markup matches a fresh render', () => {
  const key = {};
  const source = 'Cached **markup** regression';
  const fresh = renderMarkup(MessageText({ text: source }));
  const first = renderMarkup(MessageText({ text: source, cacheKey: key }));
  const second = renderMarkup(MessageText({ text: source, cacheKey: key }));
  assert.equal(first, fresh);
  assert.equal(second, fresh);
});

void test('streaming markdown is not retained across transient chunks', () => {
  const key = {};
  let renders = 0;
  const create = (source: string) => {
    renders++;
    return `rendered:${source}`;
  };
  assert.equal(
    cachedMarkdownRender(key, 'streaming-cache-regression', true, create),
    'rendered:streaming-cache-regression',
  );
  assert.equal(
    cachedMarkdownRender(key, 'streaming-cache-regression', true, create),
    'rendered:streaming-cache-regression',
  );
  assert.equal(renders, 2);
});

void test('a markdown render failure is not cached', () => {
  const key = {};
  let renders = 0;
  const create = () => {
    renders++;
    throw new Error('synthetic parse failure');
  };
  assert.throws(() =>
    cachedMarkdownRender(key, 'failing-cache-regression', false, create),
  );
  assert.throws(() =>
    cachedMarkdownRender(key, 'failing-cache-regression', false, create),
  );
  assert.equal(renders, 2);
});
