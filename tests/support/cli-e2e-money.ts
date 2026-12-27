import assert from 'node:assert/strict';

import type { CliE2eHost } from './cli-e2e-host';

type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;
interface ShownChannel {
  sellerNodeId: string;
  channelId: string;
  state: string;
  usedAtomic: string;
  depositAtomic: string;
  depositPending: boolean;
  refundSettled: boolean;
  returnsAtomic: string | null;
}

async function shown<T>(buyer: Buyer, command: string): Promise<T> {
  const run = await buyer.run(['buyer', command, '--json']);
  assert.equal(run.code, 0, run.stdout + run.stderr);
  const document: { data: T } = JSON.parse(run.stdout);
  return document.data;
}

export async function cliE2eMoney(host: CliE2eHost, buyer: Buyer) {
  const { usdcAtomic } = await shown<{ usdcAtomic: string }>(buyer, 'balance');
  const { channels } = await shown<{ channels: ShownChannel[] }>(
    buyer,
    'channels',
  );
  const rows = await Promise.all(
    channels.map(async (row) => ({
      ...row,
      heldAtomic: row.channelId ? await host.chain.balance(row.channelId) : 0n,
    })),
  );
  const sum = (values: readonly bigint[]) =>
    values.reduce((total, value) => total + value, 0n);
  return {
    walletShown: BigInt(usdcAtomic),
    wallet: await buyer.balance(),
    held: sum(rows.map((row) => row.heldAtomic)),
    used: sum(rows.map((row) => BigInt(row.usedAtomic))),
    rows,
  };
}
export type CliE2eMoney = Awaited<ReturnType<typeof cliE2eMoney>>;

export function assertCliE2eMoney(
  money: CliE2eMoney,
  expected: { funded: bigint; charged: bigint; settled?: bigint },
) {
  const seen = JSON.stringify(money, (_key, value: unknown) =>
    typeof value === 'bigint' ? String(value) : value,
  );
  assert.equal(money.walletShown, money.wallet, `wallet ${seen}`);
  assert.equal(
    money.wallet + money.held + (expected.settled ?? 0n),
    expected.funded,
    `wallet and deposits ${seen}`,
  );
  assert.equal(money.used, expected.charged, `charged ${seen}`);
  for (const row of money.rows)
    if (row.state !== 'closed' && !row.depositPending)
      assert.equal(
        row.heldAtomic,
        row.refundSettled ? 0n : BigInt(row.depositAtomic),
        `held ${seen}`,
      );
}
