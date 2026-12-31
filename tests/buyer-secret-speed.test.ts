import assert from 'node:assert/strict';
import test from 'node:test';

import { secretMasks } from '@gyblos/buyer/secret-mask';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import type { ToolChatMessage } from '@gyblos/protocol/tools';

import { user } from './support/secret-fixtures';

const CHARACTERS = 60_000;
const MAX_MILLISECONDS = 2_000;
const REPEATED = [
  ...Array.from({ length: 94 }, (_, at) => String.fromCharCode(33 + at)),
  '!?',
  '.,',
  'a:',
  'a1b!',
  'a.',
  'a-',
  'a/',
  'A_',
  '1,',
  'é',
  '…',
];

const argument = (name: string, value: string): ToolChatMessage => ({
  role: FREE_CHAT_ROLES.ASSISTANT,
  content: '',
  toolCalls: [
    { id: '1', name: 'x', arguments: JSON.stringify({ [name]: value }) },
  ],
});
const FORMS: Readonly<Record<string, (value: string) => ToolChatMessage>> = {
  'no label': (value) => user(value),
  'a password': (value) => user(`password=${value}`),
  'a quoted password': (value) => user(`password="${value}"`),
  'a password in a sentence': (value) => user(`the password is ${value}`),
  'a key': (value) => user(`api_key=${value}`),
  'a test result': (value) => user(`PASS: ${value}`),
  'a URL login': (value) => user(`https://app:${value}@host/x`),
  'a password field': (value) => argument('password', value),
  'a key field': (value) => argument('api_key', value),
};

for (const [form, message] of Object.entries(FORMS))
  void test(`${form} of any repeated character does not slow the buyer`, () => {
    for (const repeated of REPEATED) {
      const value = `a1${repeated.repeat(CHARACTERS / repeated.length)}a`;
      const mask = secretMasks(undefined)();
      const started = performance.now();
      mask.sent({ maxTokens: 10, messages: [message(value)] });
      const spent = performance.now() - started;
      assert.ok(spent < MAX_MILLISECONDS, `${repeated}: ${spent.toFixed(0)}`);
    }
  });
