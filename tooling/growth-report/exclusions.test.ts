import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { GROWTH_ERRORS } from './constants';
import { GrowthReportError } from './errors';
import { loadExclusions, parseExclusions, privatePath } from './exclusions';
import { SCENARIO_EXCLUSIONS_FILE } from './synthetic-scenario';

const REPO = '/repo';
const EXAMPLE_PATH = new URL('./exclusions.example.json', import.meta.url);

const refusal = (message: string) => (error: unknown) =>
  error instanceof GrowthReportError && error.message === message;

void test('the exclusions path comes from the environment and must be set', () => {
  assert.throws(
    () => loadExclusions({}, REPO, () => '{}'),
    refusal(GROWTH_ERRORS.exclusionsUnset),
  );
});

void test('the exclusions file must sit outside the repository', () => {
  for (const path of [
    join(REPO, 'exclusions.json'),
    join(REPO, 'tooling/growth-report/exclusions.example.json'),
    `${REPO}/nested/../exclusions.json`,
  ]) {
    assert.throws(
      () =>
        loadExclusions({ GYBLOS_GROWTH_EXCLUSIONS: path }, REPO, () => '{}'),
      refusal(GROWTH_ERRORS.privateOutside),
      path,
    );
  }
});

void test('the credits Wrangler config path is required and must sit outside the repository', () => {
  assert.throws(
    () => privatePath(undefined, REPO, GROWTH_ERRORS.creditsConfigUnset),
    refusal(GROWTH_ERRORS.creditsConfigUnset),
  );
  assert.throws(
    () =>
      privatePath(
        join(REPO, 'apps/free-credits/wrangler.jsonc'),
        REPO,
        GROWTH_ERRORS.creditsConfigUnset,
      ),
    refusal(GROWTH_ERRORS.privateOutside),
  );
  assert.equal(
    privatePath(
      '/private/credits.wrangler.json',
      REPO,
      GROWTH_ERRORS.creditsConfigUnset,
    ),
    '/private/credits.wrangler.json',
  );
});

void test('a sibling directory whose name starts with the repository name is outside it', () => {
  const exclusions = loadExclusions(
    { GYBLOS_GROWTH_EXCLUSIONS: '/repo-private/exclusions.json' },
    REPO,
    () => JSON.stringify(SCENARIO_EXCLUSIONS_FILE),
  );
  assert.equal(exclusions.accounts.size, 1);
});

void test('the exclusions file loads from its path and parses into identity sets', () => {
  const read: (path: string) => string = (path) => {
    assert.equal(path, '/private/growth/exclusions.json');
    return JSON.stringify(SCENARIO_EXCLUSIONS_FILE);
  };
  const exclusions = loadExclusions(
    { GYBLOS_GROWTH_EXCLUSIONS: '/private/growth/exclusions.json' },
    REPO,
    read,
  );
  assert.equal(exclusions.nodes.size, 2);
  assert.equal(exclusions.wallets.size, 1);
  assert.equal(exclusions.accounts.size, 1);
});

void test('a file that cannot be read gives a static refusal', () => {
  assert.throws(
    () =>
      loadExclusions(
        { GYBLOS_GROWTH_EXCLUSIONS: '/private/x.json' },
        REPO,
        () => {
          throw new Error('ENOENT /private/x.json');
        },
      ),
    refusal(GROWTH_ERRORS.exclusionsRead),
  );
});

void test('the committed example is a synthetic exclusions file that parses', () => {
  const example: unknown = JSON.parse(readFileSync(EXAMPLE_PATH, 'utf8'));
  const exclusions = parseExclusions(example);
  assert.equal(exclusions.nodes.size, 2);
  assert.equal(exclusions.wallets.size, 1);
  assert.equal(exclusions.accounts.size, 1);
});

void test('exclusions refuse unknown keys and malformed identities without echoing them', () => {
  const valid = SCENARIO_EXCLUSIONS_FILE;
  const cases: unknown[] = [
    { ...valid, extra: [] },
    { ...valid, nodes: ['not-a-node-id'] },
    { ...valid, githubAccounts: ['abc'] },
    { ...valid, wallets: ['0OIl-not-base58'] },
    { nodes: [], wallets: [] },
  ];
  for (const value of cases) {
    assert.throws(
      () => parseExclusions(value),
      (error: unknown) =>
        error instanceof GrowthReportError &&
        error.message === GROWTH_ERRORS.exclusionsShape &&
        !error.message.includes('not-a-node-id') &&
        !error.message.includes('0OIl'),
    );
  }
});

void test('the exclusions file names GitHub logins in the claim format, apart from the account IDs', () => {
  const exclusions = parseExclusions({
    ...SCENARIO_EXCLUSIONS_FILE,
    githubLogins: ['synthetic-excluded'],
  });
  assert.deepEqual([...exclusions.logins], ['synthetic-excluded']);
  assert.equal(exclusions.accounts.size, 1);
});

void test('GitHub logins outside the claim format are refused without echoing them', () => {
  for (const login of [
    'Synthetic',
    '-leading',
    'double--hyphen',
    'a'.repeat(40),
  ]) {
    assert.throws(
      () =>
        parseExclusions({ ...SCENARIO_EXCLUSIONS_FILE, githubLogins: [login] }),
      (error: unknown) =>
        error instanceof GrowthReportError &&
        error.message === GROWTH_ERRORS.exclusionsShape &&
        !error.message.includes(login),
    );
  }
});
