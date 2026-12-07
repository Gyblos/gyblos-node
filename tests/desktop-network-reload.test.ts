import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { test } from 'node:test';

import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { NETWORK_DIAGNOSTICS } from '@gyblos/desktop/network-channels';
import { networkFailure } from '@gyblos/desktop/network-diagnostics';
import { awaitReload, networkSelector } from '@gyblos/desktop/network-session';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

void test('the main process reloads the window after a switch and relaunches on the new network when the reload fails', async () => {
  const calls: string[] = [];
  const selector = networkSelector({
    initial: SOLANA_NETWORKS.DEVNET,
    retire: async () => true,
    persist: async (network) => {
      calls.push('persist:' + network);
    },
    open: async (network) => {
      calls.push('open:' + network);
    },
    reload: async () => {
      calls.push('reload');
      throw new Error('synthetic');
    },
    relaunch: () => {
      calls.push('relaunch');
    },
    failed: (phase) => {
      calls.push('failed:' + phase);
    },
  });
  assert.equal(await selector.select('mainnet'), true);
  assert.equal(selector.current(), SOLANA_NETWORKS.MAINNET);
  assert.deepEqual(calls, [
    'persist:mainnet',
    'open:mainnet',
    'reload',
    'failed:reload',
    'relaunch',
  ]);
});

void test('a failed window reload records a content-free diagnostic, and a failing sink keeps the switch', async () => {
  const canary = 'synthetic-reload-canary-' + tmpdir();
  const records: DiagnosticRecord[] = [];
  for (const sink of [
    (record: DiagnosticRecord) => records.push(record),
    () => {
      throw new Error(canary);
    },
  ]) {
    let relaunches = 0;
    const selector = networkSelector({
      initial: SOLANA_NETWORKS.DEVNET,
      retire: async () => true,
      persist: async () => undefined,
      open: async () => undefined,
      reload: async () => {
        throw new Error(canary);
      },
      relaunch: () => {
        relaunches++;
      },
      failed: networkFailure(sink),
    });
    assert.equal(await selector.select('mainnet'), true);
    assert.equal(selector.current(), SOLANA_NETWORKS.MAINNET);
    assert.equal(relaunches, 1);
  }
  assert.deepEqual(
    records.map((record) => [record.component, record.phase, record.code]),
    [
      [
        NETWORK_DIAGNOSTICS.component,
        NETWORK_DIAGNOSTICS.phases.RELOAD,
        NETWORK_DIAGNOSTICS.codes.RELOAD_FAILED,
      ],
    ],
  );
  assert.ok(!JSON.stringify(records).includes(canary));
});

void test('a window reload settles when the page loads, fails, cannot start or runs past its deadline', async () => {
  await awaitReload((settle) => {
    settle(true);
    return () => undefined;
  }, 1000);
  let stopped = 0;
  await assert.rejects(
    awaitReload((settle) => {
      setTimeout(() => settle(false), 1);
      return () => {
        stopped++;
      };
    }, 1000),
  );
  await assert.rejects(
    awaitReload(() => {
      throw new Error('synthetic');
    }, 1000),
  );
  await assert.rejects(
    awaitReload(
      () => () => {
        stopped++;
      },
      5,
    ),
  );
  assert.equal(stopped, 2);
});
