import assert from 'node:assert/strict';
import test from 'node:test';

import { pointName } from '@gyblos/explorer/board-hovered';
import { TIME_ZONE } from '@gyblos/explorer/constants';
import { zoneFormat } from '@gyblos/explorer/format';
import {
  effectiveMode,
  effectiveZone,
  needsZoneSync,
  parseTimeZone,
  serializeTimeZone,
  switchLabel,
  zoneLabel,
} from '@gyblos/explorer/time-zone';

const AT = Date.UTC(2026, 10, 28, 6, 10);
const LOCAL = TIME_ZONE.modes.LOCAL;
const UTC_MODE = TIME_ZONE.modes.UTC;

void test('a valid cookie keeps the browser zone in local mode, canonicalized', () => {
  assert.deepEqual(parseTimeZone('local|America/Santiago'), {
    mode: LOCAL,
    local: 'America/Santiago',
  });
  assert.deepEqual(parseTimeZone('local|Etc/GMT+3'), {
    mode: LOCAL,
    local: 'Etc/GMT+3',
  });
  assert.deepEqual(parseTimeZone('local|america/santiago'), {
    mode: LOCAL,
    local: 'America/Santiago',
  });
  assert.deepEqual(parseTimeZone(serializeTimeZone(LOCAL, 'Europe/Berlin')), {
    mode: LOCAL,
    local: 'Europe/Berlin',
  });
});

void test('the stored zone keeps its own spelling instead of a legacy ICU alias', () => {
  assert.equal(parseTimeZone('local|Asia/Kolkata').local, 'Asia/Kolkata');
  assert.equal(parseTimeZone('local|Europe/Kyiv').local, 'Europe/Kyiv');
  assert.equal(parseTimeZone('local|Asia/Calcutta').local, 'Asia/Calcutta');
});

void test('a browser zone that names the stored zone differently does not ask for a refresh', () => {
  const local = (zone: string | null) => ({ mode: LOCAL, local: zone });
  assert.equal(needsZoneSync(local('Asia/Calcutta'), 'Asia/Kolkata'), false);
  assert.equal(needsZoneSync(local('Asia/Kolkata'), 'Asia/Calcutta'), false);
  assert.equal(needsZoneSync(local('asia/kolkata'), 'Asia/Kolkata'), false);
  assert.equal(needsZoneSync(local('Europe/Kiev'), 'Europe/Kyiv'), false);
  assert.equal(needsZoneSync(local(null), 'Asia/Kolkata'), true);
  assert.equal(needsZoneSync(local('Europe/Berlin'), 'Asia/Kolkata'), true);
  assert.equal(needsZoneSync(local(null), null), false);
  assert.equal(needsZoneSync(local(null), 'Mars/Olympus'), false);
  assert.equal(
    needsZoneSync({ mode: UTC_MODE, local: null }, 'Asia/Kolkata'),
    false,
  );
});

void test('the control shows the mode in effect: UTC until a local zone is known', () => {
  assert.equal(effectiveMode({ mode: LOCAL, local: null }), UTC_MODE);
  assert.equal(effectiveMode({ mode: LOCAL, local: 'Europe/Berlin' }), LOCAL);
  assert.equal(effectiveMode({ mode: UTC_MODE, local: null }), UTC_MODE);
  assert.equal(effectiveMode(parseTimeZone(undefined)), UTC_MODE);
});

void test('UTC mode stores and keeps only the mode', () => {
  assert.equal(serializeTimeZone(UTC_MODE, 'Asia/Kathmandu'), 'utc');
  assert.deepEqual(parseTimeZone('utc'), { mode: UTC_MODE, local: null });
  assert.deepEqual(parseTimeZone('utc|Asia/Kolkata'), {
    mode: UTC_MODE,
    local: null,
  });
});

void test('a missing, malformed or unknown cookie falls back to UTC', () => {
  const none = { mode: LOCAL, local: null };
  for (const value of [
    undefined,
    '',
    'local',
    'bogus|America/Santiago',
    'local|America/Santiago'.repeat(8),
    'local|Mars/Olympus',
    'local|<script>',
  ])
    assert.deepEqual(parseTimeZone(value), none, String(value));
  assert.equal(effectiveZone(none), 'UTC');
  assert.equal(effectiveZone(parseTimeZone('utc')), 'UTC');
  assert.equal(
    effectiveZone(parseTimeZone('local|Europe/Berlin')),
    'Europe/Berlin',
  );
});

void test('times are shown in the chosen zone, including half and quarter hour offsets', () => {
  const santiago = zoneFormat('America/Santiago');
  assert.equal(zoneFormat('UTC').minute(AT), '2026-11-28 06:10');
  assert.equal(santiago.minute(AT), '2026-11-28 03:10');
  assert.equal(zoneFormat('Asia/Kolkata').minute(AT), '2026-11-28 11:40');
  assert.equal(zoneFormat('Asia/Kathmandu').minute(AT), '2026-11-28 11:55');
  assert.equal(
    santiago.minute(Date.UTC(2026, 10, 28, 3, 5)),
    '2026-11-28 00:05',
  );
  assert.equal(santiago.minute(null), '—');
  assert.equal(zoneFormat('UTC').zoned(AT), '2026-11-28 06:10 UTC');
  assert.equal(santiago.zoned(AT), '2026-11-28 03:10 UTC−3');
  assert.equal(
    zoneFormat('Asia/Kathmandu').zoned(AT),
    '2026-11-28 11:55 UTC+5:45',
  );
  assert.equal(zoneFormat('Asia/Kolkata').zoned(null), '—');
});

void test('an unknown zone formats in UTC instead of throwing', () => {
  const format = zoneFormat('Mars/Olympus');
  assert.equal(format.zone, 'UTC');
  assert.equal(format.zoned(AT), '2026-11-28 06:10 UTC');
});

void test('each time carries its own offset across daylight saving time', () => {
  const newYork = zoneFormat('America/New_York');
  const before = Date.UTC(2026, 2, 8, 6, 59);
  const after = Date.UTC(2026, 2, 8, 7, 0);
  assert.equal(newYork.zoned(before), '2026-03-08 01:59 UTC−5');
  assert.equal(newYork.zoned(after), '2026-03-08 03:00 UTC−4');
  assert.equal(newYork.minute(before), '2026-03-08 01:59');
  assert.equal(newYork.minute(after), '2026-03-08 03:00');
  assert.equal(zoneFormat('UTC').offset(AT), 'UTC');
  assert.equal(zoneFormat('Asia/Kolkata').offset(AT), 'UTC+5:30');
  assert.equal(
    zoneFormat('America/Santiago').offset(Date.UTC(2026, 6, 1, 12)),
    'UTC−4',
  );
});

void test('the header names the active zone with its current offset, or UTC', () => {
  assert.equal(
    zoneLabel(zoneFormat('America/Santiago'), AT),
    'America/Santiago · UTC−3',
  );
  assert.equal(zoneLabel(zoneFormat('UTC'), AT), 'UTC');
});

void test('a bar with a zoned label reads that label instead of its UTC day', () => {
  const day = '2026-11-28T06:10:00.000Z';
  const label = '2026-11-28 03:10 UTC−3';
  assert.equal(pointName({ day, label }), label);
  assert.equal(pointName({ day }), day);
});

void test('the switch name starts with its visible mode text', () => {
  assert.equal(
    switchLabel('Local', 'UTC', 'Asia/Kolkata · UTC+5:30'),
    'Local — times in Asia/Kolkata · UTC+5:30. Switch to UTC',
  );
  assert.equal(
    switchLabel('UTC', 'Local', 'UTC'),
    'UTC — times in UTC. Switch to Local',
  );
});
