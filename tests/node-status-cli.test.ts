// Owns the `gyblos seller status` contract for the running seller: service state (a launch agent counts only
// while its process runs), the daemon's last written state, served offers, receipt counts over a day and a
// week, the RUNNING/STARTING/STOPPED/NOT_CONFIRMED result and exit codes, and that it writes nothing and
// prints no home location or buyer. Offline; see node-status-refusal.test.ts for inputs it refuses.
import assert from 'node:assert/strict';
import { readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { openReceiptStore } from '@gyblos/node/receipts';
import { addSellerRentRecovery } from '@gyblos/payments-upto/seller-rent-state';
import {
  ENGINE_DONE_REASONS,
  FREE_EXECUTION_CODES,
  P2P_ROLES,
  RECEIPT_OUTCOMES,
} from '@gyblos/protocol/constants';
import { signSellerReceipt } from '@gyblos/protocol/receipt';

import { snapshot } from './support/doctor-fixture';
import { sellerRecord } from './support/receipt-fixture';
import {
  at,
  daemonReady,
  failed,
  HOUR,
  installUnit,
  NOW,
  OWNER,
  PLIST,
  status,
  storeReceipt,
  system,
  withHome,
} from './support/status-fixture';

const iso = (time: number) =>
  new Date(time).toISOString().replace(/\.\d+Z$/, 'Z');
const stoppedProbe = async () => ({ code: 3, output: '' });

void test('seller status exposes persistent unsaved receipt writes without changing storage', () =>
  withHome(async (home) => {
    await storeReceipt(home, 1, at(HOUR));
    const store = openReceiptStore({
      environment: { GYBLOS_HOME: home.home },
      role: P2P_ROLES.SELLER,
      nodeId: home.nodeId,
      maxPendingEntries: 1,
      now: () => NOW,
    });
    const [pending] = await store.listPending();
    assert.ok(pending);
    const seller = await signSellerReceipt(
      { ...sellerRecord(home.nodeId), requestId: 'ff'.repeat(16) },
      home.sign,
    );
    await assert.rejects(store.put({ seller }), {
      code: NODE_ERROR_CODES.RECEIPT_STORAGE_FULL,
    });
    const before = await snapshot(home.root);
    const output = await status(home, system(home));
    assert.match(
      output.stdout,
      /receipt queue\s+1 pending; 4096 reserved bytes; 1 rejected writes/,
    );
    assert.deepEqual(await snapshot(home.root), before);
  }));

void test('seller status: an active service with a ready daemon is RUNNING, with its receipts counted by day and week', () =>
  withHome(async (home) => {
    await daemonReady(home);
    await utimes(join(home.seller, 'status.json'), 0, (NOW - 2 * HOUR) / 1000);
    await installUnit(home);
    await storeReceipt(home, 1, at(HOUR));
    await storeReceipt(home, 2, at(2 * 24 * HOUR));
    await storeReceipt(home, 3, {
      ...at(3 * HOUR),
      ...failed(FREE_EXECUTION_CODES.TIMEOUT),
    });
    await storeReceipt(home, 4, {
      ...at(30 * HOUR),
      outcome: RECEIPT_OUTCOMES.CANCELLED,
      code: FREE_EXECUTION_CODES.CANCELLED,
      finishReason: null,
    });
    await storeReceipt(home, 5, {
      ...at(8 * 24 * HOUR),
      finishReason: ENGINE_DONE_REASONS.STOP,
    });
    const fake = system(home);
    const result = await status(home, fake);
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(fake.probes, [
      ['systemctl', '--user', 'is-active', '--quiet', 'gyblos-seller.service'],
    ]);
    assert.match(result.stdout, new RegExp(`^Seller ${home.nodeId}$`, 'm'));
    assert.match(result.stdout, new RegExp(`owner\\s+${OWNER}`));
    assert.match(result.stdout, /service\s+active/);
    assert.match(
      result.stdout,
      new RegExp(`daemon\\s+ready, written ${iso(NOW - 2 * HOUR)}`),
    );
    assert.match(result.stdout, /offer\s+qwen3-0\.6b via ollama: serving/);
    assert.match(result.stdout, /discovery\s+off/);
    assert.match(
      result.stdout,
      /last 24h\s+1 completed, 1 failed, 0 cancelled; 5 output tokens; ~166\.7 output tokens\/s$/m,
    );
    assert.match(
      result.stdout,
      /last 7 days\s+2 completed, 1 failed, 1 cancelled; 15 output tokens; ~166\.7 output tokens\/s$/m,
    );
    assert.match(
      result.stdout,
      new RegExp(`last request\\s+${iso(NOW - HOUR)}`),
    );
    assert.match(
      result.stdout,
      /code\s+FREE_EXECUTION_CANCELLED x1\n\s+code\s+FREE_EXECUTION_TIMEOUT x1/,
    );
    assert.match(result.stdout, /^Result: RUNNING$/m);
    // No buyer, request or prompt detail.
    assert.doesNotMatch(result.output, /22{8}|synthetic\/model/);
  }));

void test('seller status shows how many requests the running seller answers at once, when one was set', () =>
  withHome(async (home) => {
    await installUnit(home);
    await daemonReady(home, undefined, { maxConcurrentRequests: 5 });
    const set = await status(home, system(home));
    assert.match(set.stdout, /at once\s+up to 5 answers$/m);
    for (const fields of [{}, { maxConcurrentRequests: '5; rm' }]) {
      await daemonReady(home, undefined, fields);
      const unset = await status(home, system(home));
      assert.equal(unset.code, 0, unset.output);
      assert.doesNotMatch(unset.stdout, /at once/);
    }
  }));

void test('seller status shows how much input each model read from its cache over seven days', () =>
  withHome(async (home) => {
    const today = Math.floor(NOW / (24 * HOUR));
    const path = join(home.seller, 'cached-input.json');
    const row = (modelId: string, day: number, counts: number[]) => ({
      day,
      modelId,
      answers: counts[0],
      reported: counts[1],
      inputTokens: counts[2],
      cachedTokens: counts[3],
    });
    await installUnit(home);
    await daemonReady(home);
    assert.doesNotMatch((await status(home, system(home))).stdout, /cached/);
    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        days: [
          row('model-a', today - 7, [9, 9, 9000, 9000]),
          row('model-a', today - 6, [2, 2, 1000, 750]),
          row('model-a', today, [1, 0, 0, 0]),
          row('model-b', today, [4, 0, 0, 0]),
        ],
      }),
    );
    const shown = await status(home, system(home));
    assert.equal(shown.code, 0, shown.output);
    assert.match(
      shown.stdout,
      /cached input\s+model-a: 75\.0% of 1000 input tokens, last 7 days \(2 of 3 answers reported it\)$/m,
    );
    assert.match(
      shown.stdout,
      /cached input\s+model-b: not reported by the engine \(4 answers, last 7 days\)$/m,
    );
    for (const bad of ['{', ' '.repeat(600 * 1024)]) {
      await writeFile(path, bad);
      const unreadable = await status(home, system(home));
      assert.equal(unreadable.code, 0, unreadable.output);
      assert.match(unreadable.stdout, /cached input\s+file unreadable$/m);
    }
  }));

void test('seller status: an inactive unit is STOPPED; an active one is STARTING until the daemon is ready', () =>
  withHome(async (home) => {
    await daemonReady(home, [{ listed: false }]);
    await installUnit(home);
    const stopped = await status(home, system(home, { probe: stoppedProbe }));
    assert.equal(stopped.code, 1);
    assert.match(stopped.stdout, /service\s+inactive/);
    assert.match(
      stopped.stdout,
      /offer\s+qwen3-0\.6b via ollama: not serving yet/,
    );
    assert.match(stopped.stdout, /^Result: STOPPED$/m);
    await writeFile(
      join(home.seller, 'status.json'),
      JSON.stringify({ status: 'starting', phase: 'engines' }),
    );
    const starting = await status(home, system(home));
    assert.equal(starting.code, 1);
    assert.match(starting.stdout, /daemon\s+starting \(engines\)/);
    assert.match(starting.stdout, /^Result: STARTING$/m);
    await rm(join(home.seller, 'status.json'));
    const unwritten = await status(home, system(home));
    assert.match(unwritten.stdout, /daemon\s+never started in this home/);
    assert.match(unwritten.stdout, /^Result: STARTING$/m);
  }));

void test('seller status: a launch agent counts as active only while launchd reports its process running', () =>
  withHome(async (home) => {
    await daemonReady(home);
    await installUnit(home, PLIST);
    const mac = system(home, { platform: 'darwin', uid: 501 });
    const running = await status(home, mac);
    assert.equal(running.code, 0, running.output);
    assert.deepEqual(mac.probes, [
      ['launchctl', 'print', 'gui/501/com.gyblos.seller'],
    ]);
    // Loaded but exited or throttled: launchctl still exits 0, with no running state.
    const loaded = await status(
      home,
      system(home, {
        platform: 'darwin',
        uid: 501,
        probe: async () => ({ code: 0, output: '\tstate = not running\n' }),
      }),
    );
    assert.equal(loaded.code, 1);
    assert.match(loaded.stdout, /service\s+inactive/);
    assert.match(loaded.stdout, /^Result: STOPPED$/m);
  }));

void test('seller status: without a service, or on root or another platform, the result is NOT_CONFIRMED', () =>
  withHome(async (home) => {
    await daemonReady(home);
    for (const [overrides, state] of [
      [{}, 'not installed'],
      [{ platform: 'win32' as const }, 'unknown'],
      [{ uid: 0 }, 'unknown'],
    ] as const) {
      const fake = system(home, overrides);
      const result = await status(home, fake);
      assert.equal(result.code, 1, state);
      assert.deepEqual(fake.probes, [], state);
      assert.match(result.stdout, new RegExp(`service\\s+${state}`));
      assert.match(result.stdout, /^Result: NOT_CONFIRMED$/m);
      assert.match(result.stdout, /a stopped seller may still read "ready"/);
    }
  }));

void test('seller status: Windows has no service to read, so it never looks for a scheduled task', () =>
  withHome(async (home) => {
    await daemonReady(home);
    const fake = system(home, {
      platform: 'win32',
      accountHome: 'C:\\Users\\gyblos',
    });
    const result = await status(home, fake);
    assert.equal(result.code, 1);
    assert.deepEqual(fake.probes, []);
    assert.match(result.stdout, /service\s+unknown/);
    assert.match(result.stdout, /^Result: NOT_CONFIRMED$/m);
  }));

void test('seller status: a seller that never ran or stored a receipt reports so and nothing is created', () =>
  withHome(async (home) => {
    const before = await snapshot(home.root);
    const result = await status(home, system(home));
    assert.equal(result.code, 1);
    assert.match(result.stdout, /daemon\s+never started in this home/);
    assert.match(
      result.stdout,
      /last 7 days\s+0 completed, 0 failed, 0 cancelled; 0 output tokens$/m,
    );
    assert.match(result.stdout, /last request\s+none/);
    assert.deepEqual(await snapshot(home.root), before);
    assert.deepEqual(await readdir(home.seller), ['role.json']);
  }));

void test('seller status shows the rent the seller node has recovered', () =>
  withHome(async (home) => {
    await daemonReady(home, [{ listed: true }]);
    await installUnit(home);
    await addSellerRentRecovery(
      { GYBLOS_HOME: home.home },
      { lamports: 1_977_600n, channels: 2 },
    );
    const result = await status(home, system(home));
    assert.match(
      result.stdout,
      /^\s+rent\s+recovered 0\.001977600 SOL from 2 channel\(s\)$/m,
    );
  }));
