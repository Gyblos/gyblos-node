import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { hiddenValues } from '@gyblos/buyer/hidden-values';
import { secretMasks } from '@gyblos/buyer/secret-mask';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';

import { body, PLACEHOLDER, user } from './support/secret-fixtures';

const hidden = (text: string, declared: readonly string[] = []) =>
  secretMasks(undefined, declared)().sent({
    maxTokens: 10,
    messages: [user(text)],
  }).messages[0]?.content ?? '';
const hides = (text: string, secret: string, declared?: readonly string[]) => {
  const sent = hidden(text, declared);
  assert.ok(!sent.includes(secret), sent);
  assert.match(sent, PLACEHOLDER);
};
const HEX = '9f86d081884c7d659a2feaa0c55ad015';
const BASE64 = `${body(43)}=`;

void test('tokens of many providers are recognized by how they start', () => {
  for (const start of [
    'dop_v1_',
    'glrt-',
    'gsk_',
    'pplx-',
    'nvapi-',
    'r8_',
    'shpat_',
    'SG.',
    'xapp-1-',
    'sbp_',
    'sb_secret_',
    'dckr_pat_',
    'pypi-AgEIcHlwaS5vcmc',
    'sntryu_',
    'ntn_',
    'lin_api_',
    'phx_',
    'dapi',
    'glsa_',
    'pscale_pw_',
    'pul-',
    'rubygems_',
    'tskey-auth-',
    'xkeysib-',
    'fc-',
    'figd_',
  ])
    hides(`use ${start}${body(40)} here`, body(40));
});

void test('webhook addresses, key stores and cloud secrets are hidden', () => {
  const slack = `T0${'A1B2C3D4'}/B0${'E5F6G7H8'}/${body(24)}`;
  hides(`https://hooks.slack.com/services/${slack}`, body(24));
  hides(
    `https://discord.com/api/webhooks/123456789012345678/${body(68)}`,
    body(68),
  );
  const store = `MIIJzAIBAzCCCYIGCSqGSIb3DQEHAaCC${body(160)}`;
  hides(`pfx is ${store} ok`, store);
  hides(`key AKIA${'QWERTYUIOPASDFGH'}\nsecret ${body(40)}`, body(40));
  hides(
    `AccountName=store;AccountKey=${body(86)}==;EndpointSuffix=x`,
    body(86),
  );
});

void test('labels are recognized in the ways files, commands and people write them', () => {
  for (const [head, secret] of [
    ['app.config["SECRET_KEY"] = "', HEX],
    ['FERNET_KEY=', BASE64],
    ['APP_KEY: "', BASE64],
    ['export DJANGO_SECRET_KEY=" ', body(40)],
    ['<add key="Crypto:SecretKey" value="', BASE64],
    ['`AWS_SESSION_TOKEN`: ', body(60)],
    ['session.secret_key_base set to ', HEX],
    ['token := "', body(24)],
    ['DB_PASS="', 'vIg2GsbyxKyb'],
    ['MAIL_PWD=', 'yn?0l%8GSF=t+K_e2fs'],
    ['smtp_pass=', 'plow449x'],
    ['PGPASSWORD=', 'Pggr9fHs6wnSK'],
    ['jdbc:postgresql://db:5432/x?user=a&password=', 'zLa4jUUaCMeP'],
    ['The password is ', 'Plop585x'],
    ['APP_KEY is set to ', BASE64],
    ['decrypt it with the master key: ', HEX],
    ['loaded key=ENCRYPTION_KEY value=', HEX],
    ['zip pw: ', 'yrz2zu7'],
    ['headers.set("X-API-Key", "', HEX],
    ['AZURE_KEY=', BASE64],
    ['db password = ', 'zLaCjUUaCMePqR'],
    ['db_password = "', '@%-@6c%iv?yeChJ7UnQkW6%'],
    ['KEY_PASSPHRASE=', 'unlinked_confess_kissing_bankbook'],
    ['uses the passphrase: ', 'turret.banner.preset.folk58'],
    ['./sync --user=svc --password ', 'Ceremony1981'],
    ['curl -u aside:', 'XSVnWxiCY3676npz*oio=H'],
  ] as const)
    hides(`${head}${secret}`, secret);
  hides('<password>Eastward86</password>', 'Eastward86');
});

void test('ordinary code and public values stay readable', () => {
  for (const text of [
    'const password = getPassword(user1, options2);',
    'password: process.env.DATABASE_PASSWORD',
    'password=${DB_PASSWORD_2}',
    'type PasswordField = InputHTMLAttributes2<HTMLInputElement>',
    'passed: 128 tests, 0 failed',
    'max_tokens: 4096, token_count=128000',
    'the token is stored in localStorage',
    'the password is at least 8 characters',
    `sha256: ${HEX}${HEX}`,
    `commit ${HEX}12345678`,
    'mint EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    'primary_key: user_id_2024',
    'spring.mail.password=\nspring.mail.properties.smtp2.auth=true',
    'postgresql://app:${DB_PASSWORD_2}@db.example/app',
    'passphrase: string; confirmPassphrase: string',
    'password: userPasswordFieldLabel',
    'pass-through mode, pass 2 of 3',
    'curl -u https://example.com:8443/path1',
    'xoxb-xxxxxxxxxxxxxxxxxxxxxxxx',
  ])
    assert.equal(hidden(text), text);
});

void test('a value the user declares is hidden wherever and however it appears', () => {
  const value = 'blue horse/42 & co';
  const declared = [value];
  for (const form of [
    value,
    encodeURIComponent(value),
    Buffer.from(value).toString('base64'),
    Buffer.from(value).toString('base64url'),
  ])
    hides(`note ${form} end`, form, declared);
  const call = {
    id: 'call_1',
    name: 'Bash',
    arguments: JSON.stringify({ command: `echo ${value}` }),
  };
  const [sent] = secretMasks(undefined, declared)().sent({
    maxTokens: 10,
    messages: [{ role: 'assistant', content: '', toolCalls: [call] }],
  }).messages;
  assert.ok(!JSON.stringify(sent).includes('blue horse'));
});

void test('a declared number is hidden in a tool call that writes it as a number', () => {
  const call = { id: 'call_1', name: 'Bash', arguments: '{"pin":48151623}' };
  const [sent] = secretMasks(undefined, ['48151623'])().sent({
    maxTokens: 10,
    messages: [{ role: 'assistant', content: '', toolCalls: [call] }],
  }).messages;
  assert.ok(sent && 'toolCalls' in sent);
  const json = sent.toolCalls?.[0]?.arguments ?? '';
  assert.match(String((JSON.parse(json) as { pin: unknown }).pin), PLACEHOLDER);
});

void test('declared values come from a private file in the buyer home', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-hidden-values-'));
  const path = join(home, 'hidden-values.txt');
  try {
    assert.deepEqual(await hiddenValues(path), []);
    await writeFile(path, 'first value\r\n\n#second-1\rthird value\n', {
      mode: 0o600,
    });
    assert.deepEqual(await hiddenValues(path), [
      'first value',
      '#second-1',
      'third value',
    ]);
    await writeFile(path, 'x'.repeat(2000));
    await assert.rejects(hiddenValues(path));
    await writeFile(path, 'short\n');
    await assert.rejects(hiddenValues(path), (error: Error) => {
      assert.ok(!error.message.includes('short'));
      return true;
    });
    if (process.platform === 'win32') return;
    await writeFile(path, 'long enough\n');
    await chmod(path, 0o644);
    await assert.rejects(hiddenValues(path));
  } finally {
    await rm(home, { recursive: true });
  }
});

const roundTrip = (text: string, declared: readonly string[]) => {
  const mask = secretMasks(undefined, declared)();
  const [message] = mask.sent({
    maxTokens: 10,
    messages: [user(text)],
  }).messages;
  return { mask, text: message?.content ?? '' };
};
const toolCall = (json: string) => ({
  role: FREE_CHAT_ROLES.ASSISTANT,
  content: '',
  toolCalls: [{ id: 'call_1', name: 'Bash', arguments: json }],
});
const sentCall = (json: string, text = '', declared: readonly string[] = []) =>
  JSON.stringify(
    secretMasks(undefined, declared)().sent({
      maxTokens: 10,
      messages: [user(text), toolCall(json)],
    }).messages[1],
  );
const callJson = (sent: string) =>
  (JSON.parse(sent) as ReturnType<typeof toolCall>).toolCalls[0]?.arguments ??
  '';

void test('a declared value never uncovers the secret around it', () => {
  for (const [declared, text, secret] of [
    ['acme-admin', 'postgres://acme-admin:S3cretPw99x@db.example/a', 'S3cret'],
    ['horse42', 'DB_PASSWORD=horse42-Extra99Zqq', 'Extra99Zqq'],
    ['acme-corp', `API_TOKEN=acme-corp-${HEX}`, HEX],
    ['🐴horse', 'my 🐴horse here', 'horse'],
    ['DB_PASSWORD', 'DB_PASSWORD=Extra99Zqq77', 'Extra99Zqq77'],
    ['hors3-9! by night', 'password=hors3-9! by night', 'by night'],
  ] as const) {
    const sent = hidden(text, [declared]);
    assert.ok(!sent.includes(secret), sent);
    assert.ok(!sent.includes(declared), sent);
  }
});

void test('a long value leaves nothing behind', () => {
  const long = body(160).repeat(16);
  const jwt = `eyJ${body(40)}.eyJ${body(160)}${body(160)}.${body(160)}`;
  for (const [head, value] of [
    ['PASSWORD=', long],
    ['docker login --password ', long],
    ['password: ', jwt],
    ['token=', long.repeat(3)],
    ['use SG.', long],
  ] as const)
    assert.ok(hidden(`${head}${value}`).length < head.length + 40, head);
  assert.ok(callJson(sentCall(JSON.stringify({ password: long }))).length < 60);
});

void test('a tool call stays valid JSON whatever its strings hold', () => {
  assert.deepEqual(
    JSON.parse(callJson(sentCall('{"labels":["password=",true,12345,"x"]}'))),
    { labels: ['password=', true, 12345, 'x'] },
  );
  const json = JSON.stringify({ c: 'x\n1test!y9Kq y' });
  const sent = callJson(sentCall(json, 'password=n1test!y9Kq'));
  assert.doesNotThrow(() => JSON.parse(sent), sent);
  const pieces = [
    'password=',
    'token: ',
    '"',
    '\\',
    '\n',
    'n1test!y9Kq',
    body(20),
    ',',
    'api_key',
    ' ',
    '}',
  ];
  let state = 7;
  const next = (limit: number) => {
    state = (state * 48271) % 2147483647;
    return state % limit;
  };
  const word = () =>
    Array.from({ length: next(6) }, () => pieces[next(pieces.length)]).join('');
  for (let round = 0; round < 2000; round += 1) {
    const value = { [word()]: word(), list: [word(), next(99999), word()] };
    const result = callJson(
      sentCall(JSON.stringify(value), 'password=n1test!y9Kq', ['test!y']),
    );
    assert.doesNotThrow(() => JSON.parse(result), result);
  }
});

void test('a password keeps the code around it readable', () => {
  for (const text of [
    'insert("name","password","address1","city") ON u(address1)',
    'login({ password: input.password! })',
    'password: !!user.password',
    "password='%(password)s'",
    'password="@string/enter_password"',
    'password = :pass1word',
    'the password is wrong! still wrong!',
    'is it true that password is empty?',
    'use xai-grok-2-vision-1212 or jina_embeddings_v3_1024',
  ])
    assert.equal(hidden(text), text);
  const sent = hidden('password: test12\nsee src/test12.ts and test123');
  assert.ok(sent.endsWith('see src/test12.ts and test123'), sent);
  const json = '{"type":"password","address1":5}';
  assert.equal(callJson(sentCall(json)), json);
});

void test('a password with separators or the other quote is hidden whole', () => {
  for (const [text, rest] of [
    ['PASSWORD=abc123;def456gh', 'def456gh'],
    ['PASSWORD=ab!12cd,ef99zz', 'ef99zz'],
    ['DB_PASSWORD=Abcd3f9kQ27zz<pp1', 'd3f9kQ'],
    ['DB_PASSWORD=Abc(d3f9kQ27zzpp', 'd3f9kQ'],
    [`password="abcdef1'ghij99"`, 'ghij99'],
    [`password='abc(def1"ghij99'`, 'ghij99'],
  ] as const)
    assert.ok(!hidden(text).includes(rest), hidden(text));
  const again = hidden('Pass: Eastward86\nlog in with Eastward86');
  assert.ok(!again.includes('Eastward86'), again);
});

void test('a declared value is hidden in the encodings tools print', () => {
  const value = 'ñandú🐴 pa"ss/wo+rd?9';
  const base64 = Buffer.from(value).toString('base64').replace(/=+$/u, '');
  const escaped = JSON.stringify(value).slice(1, -1);
  const percent = encodeURIComponent(value);
  const ascii = escaped
    .replaceAll('ñ', '\\u00f1')
    .replaceAll('ú', '\\u00fa')
    .replaceAll('🐴', '\\ud83d\\udc34');
  for (const form of [
    escaped,
    ascii,
    ascii
      .replaceAll('00fa', '00FA')
      .replaceAll('00f1', '00F1')
      .replaceAll('ud83d', 'uD83D')
      .replaceAll('udc34', 'uDC34'),
    percent.replace(/%[0-9A-F]{2}/gu, (code) => code.toLowerCase()),
    percent.replaceAll('%20', '+'),
    base64,
    value.normalize('NFD'),
  ])
    assert.match(hidden(`a ${form} b`, [value]), /^a GYBLOS_SECRET_\w{12} b$/u);
});

void test('a very long labelled value is hidden without failing the request', () => {
  const long = body(160).repeat(700);
  const many = Array.from(
    { length: 256 },
    (_, index) => `token=${index}x${long.slice(0, 4000)}`,
  ).join('\n');
  for (const text of [`token=${long}\nagain ${long}`, many])
    assert.ok(!hidden(text).includes(body(160)));
  const declared = Array.from({ length: 60 }, (_, index) =>
    `${index} ñ`.repeat(200).slice(0, 1000),
  );
  assert.ok(!hidden(`a ${declared[7]} b`, declared).includes('7 ñ7'));
});

void test('nested shapes keep every secret hidden and restore exactly', () => {
  const nested = `EAAA2222bbbb3333cccc_token=${body(24)}`;
  const { mask, text } = roundTrip(
    `${nested} then API_KEY=${body(30)} horse42`,
    ['horse42'],
  );
  assert.ok(!text.includes('EAAA2222') && !text.includes(body(12)), text);
  assert.equal(mask.shown(text), `${nested} then API_KEY=${body(30)} horse42`);
  const plain = roundTrip(nested, []);
  assert.equal(plain.mask.shown(plain.text), nested);
  const pieces = [
    'EAAA2222bbbb3333cccc_',
    'glsa_',
    'token=',
    'password: ',
    'Bearer ',
    body(24),
    'horse42',
    'n1test!y9Kq',
    ' ',
    '\n',
    ':',
    '-',
  ];
  let state = 11;
  const next = () => {
    state = (state * 48271) % 2147483647;
    return pieces[state % pieces.length] ?? '';
  };
  for (let round = 0; round < 3000; round += 1) {
    const source = `${Array.from({ length: 9 }, next).join('')}\nAPI_KEY=Zq8${body(27)}`;
    const sent = roundTrip(source, ['horse42']);
    assert.ok(!sent.text.includes('horse42'), source);
    assert.ok(!sent.text.includes('Zq8'), source);
    assert.equal(sent.mask.shown(sent.text), source);
  }
});

void test('many small values in a tool call do not slow declared values down', () => {
  const declared = Array.from({ length: 60 }, (_, index) =>
    `${index}+x/`.repeat(200).slice(0, 1000),
  );
  const json = JSON.stringify(Array.from({ length: 30_000 }, (_, at) => at));
  const started = performance.now();
  assert.equal(callJson(sentCall(json, '', declared)), json);
  assert.ok(performance.now() - started < 3000);
});
