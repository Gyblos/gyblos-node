import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';

import {
  arrivalSummary,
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

void test('paced H87 schedules three minutes at 96 requests per minute on one deposit', () => {
  const profile = pressureProfile('32', '1');
  assert.equal(profile.intervalMs, 625);
  assert.equal(profile.width, 32);
  assert.equal(profile.count, 288);
  assert.equal(
    profile.requestsPerMinute,
    TRANSPORT_LIMITS.paidRequestsPerWindow,
  );
  assert.equal(profile.charged, 186624);
  assert.equal(profile.refund, '812360');
  assert.equal(profile.balance, 1812360n);
  assert.equal(pressureProfile('32').intervalMs, 0);
  assert.equal(pressureProfile('500').intervalMs, 0);
});

void test('a paced profile never changes the ordinary rate or silently enables H62', () => {
  for (const raw of ['', '0', 'yes', ' 1', '2'])
    assert.throws(() => pressureProfile('32', raw));
  assert.throws(() => pressureProfile('500', '1'));
  assert.throws(() => pressureProfile(undefined, '1'));
});

void test('paced evidence rejects missed starts, early arrivals and fabricated request peaks', () => {
  const paced = pressureProfile('32', '1');
  const times = Array.from({ length: 288 }, (_, i) => 625 * i + (i % 2));
  assert.deepEqual(arrivalSummary(paced, 3, times), {
    intervalMs: 625,
    delayMs: [0, 1, 1, 1],
  });
  assert.throws(() => arrivalSummary(paced, 0, times));
  assert.throws(() => arrivalSummary(paced, 33, times));
  assert.throws(() => arrivalSummary(paced, 1, times.slice(0, -1)));
  for (const bad of [-1, 625, Number.NaN, Infinity])
    assert.throws(() => arrivalSummary(paced, 1, [bad, ...times.slice(1)]));
  const burst = pressureProfile('32');
  assert.throws(() => arrivalSummary(burst, 31, []));
  assert.equal(arrivalSummary(burst, 32, []), undefined);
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
