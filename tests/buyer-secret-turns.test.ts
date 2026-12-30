import assert from 'node:assert/strict';
import test from 'node:test';

import { secretMasks } from '@gyblos/buyer/secret-mask';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';

import {
  base58,
  begunTurn as begun,
  body,
  GITHUB,
  only,
  PEM,
  PLACEHOLDER,
  sentBy,
  solanaKeypair,
  user,
} from './support/secret-fixtures';

const STRONG = `Zx9${body(20)}`;
const WEAK = 'test12';
const PASSWORD = 'Winter#Tree42';
const say = (content: string) => ({
  role: FREE_CHAT_ROLES.ASSISTANT,
  content,
});
const sentText = (text: string) =>
  secretMasks(undefined)().sent({ maxTokens: 10, messages: [user(text)] })
    .messages[0]?.content ?? '';

const LABELLED = [
  ['a key with a known format', GITHUB, GITHUB],
  ['a random labelled key', `api_key=${STRONG}`, STRONG],
  ['a password', `password=${PASSWORD}`, PASSWORD],
  ['a password that is not random', 'password=Hunter2!go', 'Hunter2!go'],
  ['a password without symbols', 'password=Hunter2go', 'Hunter2go'],
  ['a short password', `password=${WEAK}`, WEAK],
  ['a URL login', `postgres://app:${PASSWORD}@db/x`, PASSWORD],
] as const;

for (const [kind, question, secret] of LABELLED)
  void test(`an answer that joins text to ${kind} does not send it back`, () => {
    for (const [before, after] of [
      ['', 'a'],
      ['a', ''],
      ['', '7'],
      ['', '_'],
      ['x_', '_x'],
      ['', '-a'],
      ['', '.'],
      ['', ''],
    ] as const) {
      const { masks, mask, name } = begun(question);
      const answer = mask.shown(`Use ${before}${name}${after} now`);
      const next = [user(question), say(answer), user('go on')];
      assert.ok(!sentBy(masks(), next).includes(secret), answer);
      assert.ok(!sentBy(masks(), next.slice(1)).includes(secret), answer);
      if (secret === WEAK) continue;
      const restarted = secretMasks(undefined)();
      assert.ok(!sentBy(restarted, next).includes(secret), answer);
    }
  });

void test('a file written with text joined to a key does not send it back', () => {
  for (const [, question, secret] of LABELLED) {
    const { masks, name, call } = begun(question);
    const written = call('Write', { file_path: 'a', content: `x${name}y` });
    assert.equal(written.content.includes(secret), true);
    const history = [
      user('go on'),
      {
        ...say(''),
        toolCalls: [
          { id: 'call_1', name: 'Write', arguments: JSON.stringify(written) },
        ],
      },
    ];
    assert.ok(!sentBy(masks(), history).includes(secret), question);
    if (secret === WEAK) continue;
    const read = [user('go on'), user(`1\t${written.content}`)];
    assert.ok(!sentBy(masks(), read).includes(secret), question);
  }
});

void test('a name joined to a word stays a name in every split of an answer', () => {
  const { mask, name } = begun(GITHUB);
  for (const [text, shown] of [
    [`a ${name}b c`, `a ${name}b c`],
    [`a b${name} c`, `a b${name} c`],
    [`a "${name}" c`, `a "${GITHUB}" c`],
    [`a ${name}`, `a ${GITHUB}`],
    [`${name}. ${name}x`, `${GITHUB}. ${name}x`],
  ] as const) {
    assert.equal(mask.shown(text), shown);
    for (let at = 0; at <= text.length; at += 1) {
      const stream = mask.stream();
      const parts = [text.slice(0, at), text.slice(at)].map(stream.next);
      assert.equal(parts.join('') + stream.flush(), shown);
    }
  }
});

void test('a password given back once does not change ordinary words later', () => {
  const { masks, mask, name } = begun(`password=${WEAK}`);
  mask.shown(`It is ${name}`);
  const code = 'const test123 = latest12; run test12';
  assert.ok(sentBy(masks(), [user(code)]).includes(code));
});

void test('a value that a model made up is not hidden in later requests', () => {
  const path = 'src/v2/index.ts';
  const masks = secretMasks(undefined);
  const mask = masks();
  const planted = say(`example: password="${path}"`);
  const name = only(sentBy(mask, [user('hi'), planted, user('go on')]));
  mask.shown(`I see ${name} there`);
  assert.ok(sentBy(masks(), [user(`fix ${path}`)]).includes(path));
});

void test('text from a tool cannot push a key out of memory over many turns', () => {
  const masks = secretMasks(undefined);
  const first = masks();
  const real = `password=${PASSWORD}`;
  const answer = first.shown(`It is ${only(sentBy(first, [user(real)]))} .`);
  for (let turn = 0; turn < 20; turn += 1) {
    const mask = masks();
    const planted = Array.from(
      { length: 70 },
      (_, index) => `password=Planted#${turn}x${index}y`,
    ).join('\n');
    const { messages } = mask.sent({
      maxTokens: 10,
      messages: [user(answer), user(planted)],
    });
    mask.shown(messages[1]?.content ?? '');
  }
  assert.ok(!sentBy(masks(), [user(answer)]).includes(PASSWORD));
});

void test('a model cannot push a key it was given out of memory', () => {
  const masks = secretMasks(undefined);
  const mask = masks();
  const planted = Array.from(
    { length: 80 },
    (_, index) => `password=Planted#${index}x`,
  ).join('\n');
  const { messages } = mask.sent({
    maxTokens: 10,
    messages: [user(`password=${PASSWORD}`), say(planted)],
  });
  const [real = '', ...others] = messages.flatMap(
    ({ content }) => content.match(new RegExp(PLACEHOLDER, 'gu')) ?? [],
  );
  const answer = mask.shown(`It is ${real} .`);
  assert.ok(answer.includes(PASSWORD));
  mask.shown(others.join(' '));
  assert.ok(!sentBy(masks(), [say(answer)]).includes(PASSWORD));
});

void test('a Solana key joined to text stays hidden after a restart', () => {
  const secret = base58(solanaKeypair());
  const { name, call } = begun(secret);
  const { content } = call('Write', { content: `x${name}y` });
  assert.ok(content.includes(secret));
  const history = [user(secret), user(content)];
  assert.ok(!sentBy(secretMasks(undefined)(), history).includes(content));
});

void test('one API key does not see the values given back to another', () => {
  const masks = secretMasks(undefined);
  const first = masks('key-1');
  const name = only(sentBy(first, [user(`password=${PASSWORD}`)]));
  const answer = first.shown(`It is ${name} .`);
  assert.ok(!sentBy(masks('key-1'), [user(answer)]).includes(PASSWORD));
  for (const other of ['key-2', undefined])
    assert.ok(sentBy(masks(other), [user(answer)]).includes(PASSWORD));
});

void test('the names of tests that passed are not passwords', () => {
  const output = [
    '=== RUN   TestUserCanLogin',
    '--- PASS: TestUserCanLogin (0.00s)',
    '    --- PASS: TestUserCanLogin/admin#01 (0.00s)',
    '--- PASS: TestLoginV2With2FA (0.01s)',
    'PASS: TestUserCanLogin',
    'PASS: test_user_can_login_2',
    'PASS: t1234-basic-login.sh 12 - works',
    'PASS: gcc.c-torture/execute/20010122-1.c',
    '[INFO] PASS: testLogin2FA',
    'ok 1 PASS: login_v2_test',
    'XPASS: gcc.dg/pr12345.c',
    'PASS : TestLogin2',
    'PASS=12,FAIL=3',
    '{"Action":"output","Output":"--- PASS: TestV2Login10 (0.00s)\\n"}',
    '{"Output":"\\nPASS: TestV2Login10\\n"}',
  ].join('\n');
  assert.equal(sentText(output), output);
});

void test('a password beside a pass label is still hidden', () => {
  for (const text of [
    'DB_PASS=TestUser2024',
    'DB_PASS: TestUser2024',
    'mail.pass=Test_User24x',
    'pass: hunter2go',
    'PASS: hunter2!go',
    'USER: admin\nPASS: Hunter2go99',
    'PASS: xK9mQ2vL8pR4',
    `PASS: ${body(32)}`,
    'login:\n    PASS: Hunter2go99',
    'pass: Test_User24x',
    'mysql pass: FuzzX9k2m1q8',
    'password: "RedFoxJump"',
    'PASS=12,Hunter2go',
    'USER: admin PASS: Hunter2go99',
    'PASS=Hunter2go99',
    '"pass": "TestUser2024"',
    'password: zLaCjUUaCMePqR',
    'pass: ykXQiPaxSkFLnK',
  ])
    assert.match(sentText(text), PLACEHOLDER, text);
});

void test('a long word beside PASS does not slow the buyer', () => {
  for (const tail of [
    'ABCDEFGH',
    '01234567',
    '_abcdefg',
    'AaBbCc01',
    'a/b.c-d_',
  ]) {
    const started = performance.now();
    sentText(`PASS: Fuzz${tail.repeat(5_000)}!`);
    assert.ok(performance.now() - started < 2000, tail);
  }
});
