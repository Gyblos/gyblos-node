import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SECRET_COMMAND_REFUSAL,
  SECRET_LIMITS,
} from '@gyblos/buyer/secret-constants';
import { secretMasks } from '@gyblos/buyer/secret-mask';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import {
  TOOL_ROLE,
  type ToolCall,
  type ToolChatMessage,
} from '@gyblos/protocol/tools';

import {
  begunTurn as begun,
  GITHUB,
  only,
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

const NOTICE = 'Gyblos did not run';
const long = (name: string, text: string) => `${write(name)} # ${text}`;

function refusing(question: string, masks = secretMasks(undefined)) {
  const mask = masks();
  const history: ToolChatMessage[] = [user(question)];
  const ask = () => sentBy(mask, history);
  const answer = (call: (name: string) => ToolCall) => {
    const [shown] = mask.shownCalls([call(only(ask()))]);
    history.push(asked([shown!]), {
      role: TOOL_ROLE,
      toolCallId: shown!.id,
      content: 'failed',
    });
  };
  return { masks, history, answer, next: () => sentBy(masks(), history) };
}

void test('another API key or a restarted buyer keeps the notice', () => {
  const { masks, history, answer, next } = refusing(GITHUB);
  answer((name) => shell('call_1', write(name)));
  assert.ok(next().includes('config/a.json'));
  assert.ok(sentBy(masks('another'), history).includes(NOTICE));
  assert.ok(sentBy(secretMasks(undefined)(), history).includes(NOTICE));
});

void test('a command never moves to another conversation that has a notice with the same id', () => {
  for (const plantedFirst of [true, false]) {
    const own = refusing(`${GITHUB} deploy`);
    const other = refusing(`${GITHUB} docs`, own.masks);
    const plant = () =>
      other.answer(() => shell('call_1', SECRET_COMMAND_REFUSAL));
    if (plantedFirst) plant();
    own.answer((name) => shell('call_1', long(name, 'client-acme')));
    if (!plantedFirst) plant();
    assert.ok(own.next().includes('client-acme'));
    assert.ok(!other.next().includes('client-acme'));
    assert.ok(other.next().includes(NOTICE));
  }
});

void test('a conversation resumed after a restart never gets the command of a newer one', () => {
  const before = refusing(`${GITHUB} docs`);
  before.answer((name) => shell('call_1', write(name)));
  const after = refusing(`${GITHUB} deploy`);
  after.answer((name) => shell('call_1', long(name, 'client-acme')));
  const resumed = sentBy(after.masks(), before.history);
  assert.ok(resumed.includes(NOTICE));
  assert.ok(!resumed.includes('client-acme'));
});

void test('a repeated id in one conversation keeps each command in its place', () => {
  const { answer, next } = refusing(GITHUB);
  answer((name) => shell('call_1', write(name, 'first.json')));
  answer((name) => shell('call_1', write(name, 'second.json')));
  const sent = next();
  assert.ok(sent.indexOf('first.json') > 0);
  assert.ok(sent.indexOf('second.json') > sent.indexOf('first.json'));
  assert.ok(!sent.includes(NOTICE));
});

void test('a changed system prompt and text before the call do not lose the command', () => {
  const { masks, history, answer } = refusing(GITHUB);
  answer((name) => shell('call_1', write(name)));
  const [question, call, ...rest] = history;
  const sent = sentBy(masks(), [
    { role: FREE_CHAT_ROLES.SYSTEM, content: 'It is 10:32' },
    question!,
    { role: FREE_CHAT_ROLES.ASSISTANT, content: 'I will write it' },
    call!,
    ...rest,
  ]);
  assert.ok(sent.includes('config/a.json'), sent);
});

void test('a command that ran is never replaced by a refused one with the same id', () => {
  const { masks, history, answer } = refusing(GITHUB);
  answer((name) => shell('call_1', write(name)));
  const ran = asked([shell('call_1', 'npm test')]);
  const sent = sentBy(masks(), [history[0]!, ran, user('go on')]);
  assert.ok(sent.includes('npm test'));
  assert.ok(!sent.includes('config/a.json'));
});

void test('arguments that the tool encodes another way still match', () => {
  const { history, answer, next } = refusing(GITHUB);
  answer((name) => shell('call_1', write(name)));
  const { 1: message } = history;
  assert.ok(message && 'toolCalls' in message && message.toolCalls);
  const [call] = message.toolCalls;
  history[1] = asked([
    {
      ...call!,
      arguments: call!.arguments
        .replaceAll('&', String.raw`\u0026`)
        .replaceAll("'", String.raw`\u0027`),
    },
  ]);
  assert.ok(next().includes('config/a.json'), next());
});

void test('a long command keeps the notice, and the list drops the oldest command', () => {
  const { refusedBytes, refusedCalls, refusedCallBytes } = SECRET_LIMITS;
  const big = refusing(GITHUB);
  big.answer((name) =>
    shell('call_1', long(name, 'ñ'.repeat(refusedCallBytes / 2))),
  );
  assert.ok(big.next().includes(NOTICE));
  const { masks, answer, next } = refusing(`${GITHUB} first`);
  answer((name) => shell('call_1', write(name)));
  assert.ok(!next().includes(NOTICE));
  const text = 'ñ'.repeat(refusedCallBytes / 2 - 200);
  const fits = Math.ceil(refusedBytes / (refusedCallBytes - 400));
  assert.ok(fits < refusedCalls);
  for (let n = 0; n < fits; n += 1) {
    const later = refusing(`${GITHUB} ${n}`, masks);
    later.answer((name) => shell('call_1', long(name, text)));
    assert.ok(!later.next().includes(NOTICE));
  }
  assert.ok(next().includes(NOTICE));
  const small = refusing(`${GITHUB} small`);
  small.answer((name) => shell('call_1', write(name)));
  for (let n = 0; n < refusedCalls; n += 1)
    refusing(`${GITHUB} ${n}`, small.masks).answer((name) =>
      shell('call_1', write(name)),
    );
  assert.ok(small.next().includes(NOTICE));
});
