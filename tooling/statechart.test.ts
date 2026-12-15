import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BUYER_CHANNEL_STATES,
  BUYER_CHANNEL_VIEW_TRANSITIONS,
} from '@gyblos/node/constants';

import { rendered, statechart } from './statechart';

void test('the generated statechart names every buyer channel view state and every rule', () => {
  const diagram = statechart();
  for (const state of Object.values(BUYER_CHANNEL_STATES))
    assert.ok(diagram.includes(state), `missing ${state}`);
  for (const rule of BUYER_CHANNEL_VIEW_TRANSITIONS)
    assert.ok(diagram.includes(rule.cause), `missing ${rule.cause}`);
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
