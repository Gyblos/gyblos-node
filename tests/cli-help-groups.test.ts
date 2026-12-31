import assert from 'node:assert/strict';
import test from 'node:test';

import { BUYER_COMMANDS } from '@gyblos/buyer/command-constants';
import { USAGE as BUYER_USAGE } from '@gyblos/node-app/buyer-entry';
import { USAGE as GYBLOS_USAGE } from '@gyblos/node-app/cli';

const HEADING = /^[A-Z][A-Za-z ]*:$/;
const GROUPED = /^ {2}gyblos /;
const COMMAND_LINE = /^\s*gyblos /;

function sections(usage: string) {
  const [first, ...rest] = usage.split('\n');
  const groups: { heading: string; lines: string[] }[] = [];
  const stray: string[] = [];
  for (const line of rest) {
    const group = groups.at(-1);
    if (HEADING.test(line))
      groups.push({ heading: line.slice(0, -1), lines: [] });
    else if (GROUPED.test(line) && group) group.lines.push(line.trim());
    else if (COMMAND_LINE.test(line)) stray.push(line);
  }
  return { first, groups, stray };
}

void test('buyer help groups every buyer command under exactly one task heading', () => {
  const { first, groups, stray } = sections(BUYER_USAGE);
  assert.equal(first, 'Usage: gyblos buyer <command> [options]');
  assert.deepEqual(stray, []);
  assert.deepEqual(
    groups.map((group) => group.heading),
    [
      'Get started',
      'Account',
      'Set up and check',
      'Ask models',
      'Spending',
      'Payment channels',
    ],
  );
  for (const command of Object.values(BUYER_COMMANDS)) {
    const owners = groups.filter((group) =>
      group.lines.some((line) => line.split(/\s+/)[2] === command),
    );
    assert.equal(owners.length, 1, command);
  }
  const channels = groups.find((group) => group.heading === 'Payment channels');
  assert.ok(
    channels?.lines.some((line) =>
      line.startsWith('gyblos buyer max-channels '),
    ),
  );
});

void test('gyblos help groups every command line under exactly one task heading', () => {
  const { first, groups, stray } = sections(GYBLOS_USAGE);
  assert.equal(first, 'Usage: gyblos <command> [options]');
  assert.deepEqual(stray, []);
  assert.deepEqual(
    groups.map((group) => group.heading),
    ['Set up', 'Run', 'Check', 'Public listing', 'Promo codes', 'Buyer'],
  );
  const promo = groups.find((group) => group.heading === 'Promo codes');
  assert.deepEqual(
    promo?.lines.map((line) => line.split(/\s+/).slice(0, 3).join(' ')),
    ['gyblos seller promo'],
  );
  const lines = groups.flatMap((group) => group.lines);
  assert.equal(new Set(lines).size, lines.length);
  for (const command of [
    'gyblos seller start',
    'gyblos seller init',
    'gyblos seller service install',
    'gyblos seller service uninstall',
    'gyblos seller service stop',
    'gyblos seller service start',
    'gyblos seller service restart',
    'gyblos seller update',
    'gyblos seller status',
    'gyblos seller register',
    'gyblos seller rpc',
    'gyblos seller verify github',
    'gyblos seller promo',
    'gyblos seller name',
    'gyblos setup',
    'gyblos tokenizer',
    'gyblos config validate',
    'gyblos doctor',
    'gyblos logs',
    'gyblos --version',
    'gyblos buyer',
  ])
    assert.ok(
      lines.some((line) => line === command || line.startsWith(`${command} `)),
      command,
    );
});
