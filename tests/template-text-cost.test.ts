import assert from 'node:assert/strict';
import { test } from 'node:test';

import { renderInferenceConversation } from '@gyblos/engine-ollama/tool-template';
import { FREE_EXECUTION } from '@gyblos/protocol/constants';

const user = (content: string) => [{ role: 'user', content }] as const;

void test('checking the text costs the same work per letter however it is written', () => {
  const spent = (letters: number) => {
    const text = '<|'.repeat(letters / 2);
    const start = process.cpuUsage();
    renderInferenceConversation(user(text));
    const { user: used, system } = process.cpuUsage(start);
    return (used + system) / 1000;
  };
  spent(1024);
  const longest = spent(FREE_EXECUTION.inputBytes);
  assert.ok(longest < 500, `${longest} ms of processor time`);
});
