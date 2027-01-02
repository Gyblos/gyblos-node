import assert from 'node:assert/strict';
import { test } from 'node:test';

import { toolOfKey } from '../apps/desktop/src/ui/AgentTools';
import { suggestedName } from '../apps/desktop/src/ui/KeyMaker';

void test('a key shows the logo of the tool its name starts with', () => {
  assert.equal(toolOfKey('Claude Code'), 'claude');
  assert.equal(toolOfKey('Codex 2'), 'codex');
  assert.equal(toolOfKey('My app'), 'other');
  assert.equal(toolOfKey('Pipeline'), 'other');
});

void test('a suggested key name is never already in use', () => {
  const names = (...used: string[]) => used.map((name) => ({ name }));
  assert.equal(suggestedName('codex', []), 'Codex');
  assert.equal(suggestedName('codex', names('Codex')), 'Codex 2');
  assert.equal(suggestedName('codex', names('Codex', 'Codex 3')), 'Codex 2');
  assert.equal(suggestedName('pi', names('Pipeline')), 'Pi');
});
