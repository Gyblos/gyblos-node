import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';

import {
  lengths,
  pressureProfile,
  terminalSummary,
} from './channel-pressure-profile';

void test('H87 uses three windows of mixed requests inside the ordinary paid rate', () => {
  const profile = pressureProfile('32');
  assert.equal(profile.width, 32);
  assert.equal(profile.count, 96);
  assert.equal(
    profile.requestsPerMinute,
    TRANSPORT_LIMITS.paidRequestsPerWindow,
  );
  assert.ok(profile.count + 1 <= profile.requestsPerMinute);
  assert.deepEqual(lengths, [8, 32, 64, 96]);
  assert.equal(profile.charged, 62208);
  assert.equal(profile.refund, '936776');
  assert.equal(profile.balance, 1936776n);
});

void test('H62 still runs 500 workers with its distinct lab rate and settlement', () => {
  const profile = pressureProfile();
  assert.deepEqual(pressureProfile('500'), profile);
  assert.equal(profile.width, 500);
  assert.equal(profile.count, 1000);
  assert.equal(profile.requestsPerMinute, 1001);
  assert.equal(profile.charged, 648000);
  assert.equal(profile.refund, '350984');
  assert.equal(profile.balance, 1350984n);
});

void test('an unsupported pressure window cannot default to the heavier load', () => {
  for (const raw of ['', '032', ' 32', '0', '96', '501'])
    assert.throws(() => pressureProfile(raw));
});

void test('H87 reports nearest-rank terminal waits for every request including the slowest', () => {
  const profile = pressureProfile('32');
  const samples = Array.from({ length: 96 }, (_, index) => 96 - index);
  assert.deepEqual(terminalSummary(profile, 17, 32, samples), {
    peak: 17,
    backlog: 32,
    terminal: [48, 92, 96, 96],
  });
  assert.throws(() => terminalSummary(profile, 17, 32, samples.slice(1)));
  assert.throws(() =>
    terminalSummary(profile, 17, 32, [Infinity, ...samples.slice(1)]),
  );
});

void test('a successful rolling run needs real adapter activity and a bounded terminal backlog', () => {
  const profile = pressureProfile();
  const times = Array.from({ length: profile.count }, () => 1);
  for (const invalid of [0, -1, 0.5, profile.width + 1, Number.NaN]) {
    assert.throws(() => terminalSummary(profile, invalid, 1, times));
    assert.throws(() => terminalSummary(profile, 1, invalid, times));
  }
});
