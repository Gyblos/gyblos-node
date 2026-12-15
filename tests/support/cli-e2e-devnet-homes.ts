import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { SOLANA_CHAINS } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { parseRoleConfig } from '@gyblos/node/roles';
import type { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import type { P2PRole } from '@gyblos/protocol/constants';

import { DEVNET_E2E, redact, type DevnetChain } from './cli-e2e-devnet-chain';
import { cliE2eRun } from './cli-e2e-process';

const DEVNET = SOLANA_CHAINS[SOLANA_NETWORKS.DEVNET];

export async function waitFunded(
  chain: DevnetChain,
  needs: { label: string; owner: string; lamports: bigint; tokens: bigint }[],
) {
  const deadline = Date.now() + DEVNET_E2E.fundingMs;
  console.log(
    JSON.stringify({
      fund: needs.map((need) => ({
        label: need.label,
        address: need.owner,
        sol: Number(need.lamports) / 1e9,
        usdc: Number(need.tokens) / 1e6,
      })),
    }),
  );
  for (;;) {
    const missing = [];
    for (const need of needs) {
      const lamports = await chain.lamports(need.owner);
      const tokens = need.tokens
        ? await chain.tokens(need.owner, DEVNET.usdc)
        : 0n;
      if (lamports < need.lamports || tokens < need.tokens)
        missing.push(need.label);
    }
    if (!missing.length) return;
    assert.ok(Date.now() < deadline, `not funded: ${missing.join(', ')}`);
    await delay(DEVNET_E2E.fundingPollMs);
  }
}

export async function readRole(environment: NodeJS.ProcessEnv, role: P2PRole) {
  return parseRoleConfig(
    JSON.parse(
      await readFile(
        rolePathIn(environment, role, ROLE_FILES.roleConfig),
        'utf8',
      ),
    ),
  );
}

export async function roleDiagnostics(
  role: P2PRole,
  env: NodeJS.ProcessEnv,
  home: string,
) {
  const logs = await cliE2eRun(
    [
      'logs',
      '--role',
      role,
      '--json',
      '--level',
      'warn',
      '--limit',
      DEVNET_E2E.logLimit,
    ],
    { cwd: home, env },
  ).catch(() => undefined);
  return logs?.stdout.slice(-DEVNET_E2E.failureChars * 4);
}

export function poolSummary(
  entries: Awaited<ReturnType<typeof inspectBatchPool>>,
) {
  return entries.map((entry) => ({
    channel: entry.stored?.snapshot?.channelId
      ? redact(entry.stored.snapshot.channelId)
      : undefined,
    state: entry.stored?.snapshot?.state,
    refunded: entry.refundedAtomic,
    uncertain: entry.uncertain,
  }));
}
