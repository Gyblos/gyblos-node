import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { test } from 'node:test';

import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { NETWORK_DIAGNOSTICS } from '@gyblos/desktop/network-channels';
import { networkFailure } from '@gyblos/desktop/network-diagnostics';
import { networkSelector } from '@gyblos/desktop/network-session';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

void test('a failed network save and reopen records a content-free diagnostic, and a failing sink preserves relaunch', async () => {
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
      persist: async () => {
        throw new Error(canary);
      },
      reopen: async () => {
        throw new Error(canary);
      },
      relaunch: () => {
        relaunches++;
      },
      failed: networkFailure(sink),
    });
    assert.equal(await selector.select('mainnet'), false);
    assert.equal(selector.current(), SOLANA_NETWORKS.DEVNET);
    assert.equal(relaunches, 1);
  }
  assert.deepEqual(
    records.map((record) => [record.component, record.phase, record.code]),
    [
      [
        NETWORK_DIAGNOSTICS.component,
        NETWORK_DIAGNOSTICS.phases.SAVE,
        NETWORK_DIAGNOSTICS.codes.SAVE_FAILED,
      ],
      [
        NETWORK_DIAGNOSTICS.component,
        NETWORK_DIAGNOSTICS.phases.OPEN,
        NETWORK_DIAGNOSTICS.codes.OPEN_FAILED,
      ],
    ],
  );
  assert.ok(!JSON.stringify(records).includes(canary));
});
