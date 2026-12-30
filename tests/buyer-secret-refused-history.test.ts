import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SECRET_COMMAND_REFUSAL,
  SECRET_LIMITS,
} from '@gyblos/buyer/secret-constants';
import { secretMasks } from '@gyblos/buyer/secret-mask';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import type { ToolCall } from '@gyblos/protocol/tools';

import {
  begunTurn as begun,
  GITHUB,
  sentBy,
  user,
} from './support/secret-fixtures';

const shell = (id: string, cmd: string): ToolCall => ({
  id,
  name: 'exec_command',
  arguments: JSON.stringify({ cmd }),
});
const asked = (toolCalls: ToolCall[]) => ({
  role: FREE_CHAT_ROLES.ASSISTANT,
  content: '',
  toolCalls,
});
const write = (name: string, file = 'a.json') =>
  `mkdir -p config && echo '{"token":"${name}"}' > config/${file}`;

void test('the seller reads the command it wrote, not the notice that ran in its place', () => {
  const { masks, mask, name } = begun(GITHUB);
  const own = shell('call_1', write(name));
  const [shown] = mask.shownCalls([own]);
  assert.deepEqual(JSON.parse(shown!.arguments), {
    cmd: SECRET_COMMAND_REFUSAL,
  });
  const reindented = {
    ...shown!,
    arguments: JSON.stringify(JSON.parse(shown!.arguments), null, 2),
  };
  for (const call of [shown!, reindented]) {
    const sent = sentBy(masks(), [user(GITHUB), asked([call]), user('go on')]);
    assert.ok(sent.includes(JSON.stringify(own.arguments)), sent);
    assert.ok(!sent.includes('Gyblos did not run'), sent);
    assert.ok(!sent.includes(GITHUB), sent);
  }
});

void test('another API key, a reused id or a restarted buyer keeps the notice', () => {
  const { masks, mask, name } = begun(GITHUB);
  const [shown] = mask.shownCalls([shell('call_1', write(name))]);
  const history = [user(GITHUB), asked([shown!]), user('go on')];
  const notice = 'Gyblos did not run';
  assert.ok(sentBy(masks('another'), history).includes(notice));
  assert.ok(sentBy(secretMasks(undefined)(), history).includes(notice));
  mask.shownCalls([shell('call_1', write(name, 'b.json'))]);
  assert.ok(sentBy(masks(), history).includes(notice));
  mask.shownCalls([shell('call_1', write(name))]);
  assert.ok(sentBy(masks(), history).includes(notice));
});

void test('a command that ran is never replaced by a refused one with the same id', () => {
  const { masks, mask, name } = begun(GITHUB);
  mask.shownCalls([shell('call_1', write(name))]);
  const ran = shell('call_1', 'npm test');
  const sent = sentBy(masks(), [user(GITHUB), asked([ran]), user('go on')]);
  assert.ok(sent.includes('npm test'));
  assert.ok(!sent.includes('config/a.json'));
});

void test('the buyer keeps a bounded list of refused commands and drops the oldest', () => {
  const { masks, mask, name } = begun(GITHUB);
  const calls = Array.from({ length: SECRET_LIMITS.refusedCalls + 1 }, (_, n) =>
    shell(`call_${n}`, write(name, `${n}.json`)),
  );
  const shown = calls.map((call) => mask.shownCalls([call])[0]!);
  const sent = (call: ToolCall) =>
    sentBy(masks(), [user(GITHUB), asked([call]), user('go on')]);
  assert.ok(sent(shown[0]!).includes('Gyblos did not run'));
  assert.ok(sent(shown.at(-1)!).includes(`${SECRET_LIMITS.refusedCalls}.json`));
  const long = shell(
    'call_long',
    `${write(name)} # ${'x'.repeat(SECRET_LIMITS.refusedCharacters)}`,
  );
  const [refused] = mask.shownCalls([long]);
  assert.ok(sent(refused!).includes('Gyblos did not run'));
  assert.ok(sent(shown.at(-1)!).includes(`${SECRET_LIMITS.refusedCalls}.json`));
});
