import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { hiddenValues } from '@gyblos/buyer/hidden-values';
import { secretMasks } from '@gyblos/buyer/secret-mask';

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
    ['props.put("mail.pass", "', 'Diabetes2021#'],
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
    await writeFile(path, 'first value\r\n\n#second-1\n', { mode: 0o600 });
    assert.deepEqual(await hiddenValues(path), ['first value', '#second-1']);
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
