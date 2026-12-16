import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BUYER_CHANNEL_STATES,
  BUYER_CHANNEL_VIEW_TRANSITIONS,
} from '@gyblos/node/constants';

import { rendered, statechart } from './statechart';

void test('the generated statechart names every buyer channel view state and every rule', () => {
  const diagram = statechart();
  const nodes = new Set(
    diagram.split('\n').flatMap((line) => {
      const edge = /^ {2}(\S+) --> (\S+) : /.exec(line);
      return edge === null ? [] : [edge[1]!, edge[2]!];
    }),
  );
  for (const state of Object.values(BUYER_CHANNEL_STATES))
    assert.ok(nodes.has(state), `missing ${state}`);
  for (const rule of BUYER_CHANNEL_VIEW_TRANSITIONS)
    assert.ok(diagram.includes(rule.cause), `missing ${rule.cause}`);
  const edges = diagram
    .split('\n')
    .filter((line) => line.startsWith('  ') && line.includes(' --> '));
  const expected = BUYER_CHANNEL_VIEW_TRANSITIONS.reduce(
    (total, rule) =>
      total +
      (rule.from === 'any' ? 1 : rule.from.length) -
      (rule.from === 'any'
        ? 0
        : rule.from.filter((state) => state === rule.to).length),
    0,
  );
  assert.equal(
    edges.length,
    expected + 1,
    'one edge per rule source plus the terminal',
  );
  assert.match(diagram, /^```mermaid\nstateDiagram-v2\n/);
});

void test('regeneration replaces only the marked block and refuses a document without markers', () => {
  const document =
    'before\n<!-- statechart:begin -->\n<!-- statechart:end -->\nafter\n';
  const once = rendered(document);
  const twice = rendered(once);
  assert.equal(twice, once);
  assert.ok(once.startsWith('before\n'));
  assert.ok(once.endsWith('\nafter\n'));
  assert.throws(() => rendered('no markers here'), /statechart markers/);
});
