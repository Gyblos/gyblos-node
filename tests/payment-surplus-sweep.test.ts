import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { SOLANA_DEVNET_CAIP2 } from '@x402/svm';
import { UPTO_PROGRAM, uptoTokenAccount } from 'x402-upto-metered';

import { gyblosFeeTreasury } from '@gyblos/config/chain';
import { decodeTransaction } from '@gyblos/metrics-collector/chain/decode';
import { PAYMENT_BINDING } from '@gyblos/protocol/constants';

import { DEVNET_CHAIN } from './support/metrics-collector';

interface SweepFixture {
  network: string;
  mint: string;
  channel: string;
  payer: string;
  recipients: readonly { owner: string; bps: number }[];
  programTreasuryOwner: string;
  open: { signature: string; slot: number; depositAtomic: string };
  settle: { signature: string; slot: number; settledAtomic: string };
  deltas: readonly { owner: string; deltaAtomic: string }[];
}

function textField(row: Map<string, unknown>, name: string): string {
  const value = row.get(name);
  if (typeof value !== 'string' || value.length === 0)
    throw new Error(`fixture: ${name} missing`);
  return value;
}

function numField(row: Map<string, unknown>, name: string): number {
  const value = row.get(name);
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error(`fixture: ${name} missing`);
  return value;
}

function objectField(
  row: Map<string, unknown>,
  name: string,
): Map<string, unknown> {
  const value = row.get(name);
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error(`fixture: ${name} missing`);
  return new Map(Object.entries(value));
}

function sweepFixture(): SweepFixture {
  const parsed: unknown = JSON.parse(
    readFileSync(
      new URL('./fixtures/surplus-sweep-devnet.json', import.meta.url),
      'utf8',
    ),
  );
  if (typeof parsed !== 'object' || parsed === null)
    throw new Error('fixture: not an object');
  const row = new Map(Object.entries(parsed));
  const recipients = row.get('recipients');
  if (!Array.isArray(recipients))
    throw new Error('fixture: recipients missing');
  const deltas = row.get('deltas');
  if (!Array.isArray(deltas)) throw new Error('fixture: deltas missing');
  const open = objectField(row, 'open');
  const settle = objectField(row, 'settle');
  return {
    network: textField(row, 'network'),
    mint: textField(row, 'mint'),
    channel: textField(row, 'channel'),
    payer: textField(row, 'payer'),
    recipients: recipients.map((entry) => {
      if (typeof entry !== 'object' || entry === null)
        throw new Error('fixture: recipient not an object');
      const recipient = new Map(Object.entries(entry));
      const bps = recipient.get('bps');
      if (typeof bps !== 'number') throw new Error('fixture: bps missing');
      return { owner: textField(recipient, 'owner'), bps };
    }),
    programTreasuryOwner: textField(row, 'programTreasuryOwner'),
    open: {
      signature: textField(open, 'signature'),
      slot: numField(open, 'slot'),
      depositAtomic: textField(open, 'depositAtomic'),
    },
    settle: {
      signature: textField(settle, 'signature'),
      slot: numField(settle, 'slot'),
      settledAtomic: textField(settle, 'settledAtomic'),
    },
    deltas: deltas.map((entry) => {
      if (typeof entry !== 'object' || entry === null)
        throw new Error('fixture: delta not an object');
      const delta = new Map(Object.entries(entry));
      return {
        owner: textField(delta, 'owner'),
        deltaAtomic: textField(delta, 'deltaAtomic'),
      };
    }),
  };
}

const rawFixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`./fixtures/chain/devnet-${name}.json`, import.meta.url),
      'utf8',
    ),
  );

function rawSlot(name: string): number {
  const parsed: unknown = rawFixture(name);
  if (typeof parsed !== 'object' || parsed === null)
    throw new Error('fixture: not an object');
  const slot = new Map(Object.entries(parsed)).get('slot');
  if (typeof slot !== 'number') throw new Error('fixture: slot missing');
  return slot;
}

function objectRows(value: unknown, path: string): Map<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error(`fixture: ${path} missing`);
  return value.map((entry) => {
    if (typeof entry !== 'object' || entry === null)
      throw new Error(`fixture: ${path} entry not an object`);
    return new Map(Object.entries(entry));
  });
}

function batchTransfers(rawSettle: unknown) {
  if (typeof rawSettle !== 'object' || rawSettle === null)
    throw new Error('fixture: not an object');
  const meta = objectField(new Map(Object.entries(rawSettle)), 'meta');
  const groups = objectRows(meta.get('innerInstructions'), 'innerInstructions');
  const transfers: { amount: string; destination: string }[] = [];
  for (const group of groups)
    for (const instruction of objectRows(
      group.get('instructions'),
      'instructions',
    )) {
      const parsed = instruction.get('parsed');
      if (typeof parsed !== 'object' || parsed === null) continue;
      const parsedRow = new Map(Object.entries(parsed));
      if (parsedRow.get('type') !== 'batch') continue;
      const info = objectField(parsedRow, 'info');
      for (const transfer of objectRows(
        info.get('instructions'),
        'batch instructions',
      )) {
        const transferInfo = objectField(transfer, 'info');
        const tokenAmount = objectField(transferInfo, 'tokenAmount');
        transfers.push({
          amount: textField(tokenAmount, 'amount'),
          destination: textField(transferInfo, 'destination'),
        });
      }
    }
  return transfers;
}

function tokenBalanceOwners(rawSettle: unknown): string[] {
  if (typeof rawSettle !== 'object' || rawSettle === null)
    throw new Error('fixture: not an object');
  const meta = objectField(new Map(Object.entries(rawSettle)), 'meta');
  const owners: string[] = [];
  for (const key of ['preTokenBalances', 'postTokenBalances'] as const)
    for (const balance of objectRows(meta.get(key), key))
      owners.push(textField(balance, 'owner'));
  return owners;
}

function lamportsOf(rawSettle: unknown, pubkey: string): [number, number] {
  if (typeof rawSettle !== 'object' || rawSettle === null)
    throw new Error('fixture: not an object');
  const row = new Map(Object.entries(rawSettle));
  const transaction = objectField(row, 'transaction');
  const message = objectField(transaction, 'message');
  const keys = objectRows(message.get('accountKeys'), 'accountKeys');
  const index = keys.findIndex((key) => key.get('pubkey') === pubkey);
  if (index < 0) throw new Error(`fixture: ${pubkey} not an account key`);
  const meta = objectField(row, 'meta');
  const pre = meta.get('preBalances');
  const post = meta.get('postBalances');
  if (!Array.isArray(pre) || !Array.isArray(post))
    throw new Error('fixture: balances missing');
  const before = pre[index];
  const after = post[index];
  if (
    typeof before !== 'number' ||
    typeof after !== 'number' ||
    !Number.isSafeInteger(before) ||
    !Number.isSafeInteger(after)
  )
    throw new Error('fixture: balance not an integer');
  return [before, after];
}

void test('the surplus-sweep pair carries token dust the floored shares cannot divide', () => {
  const fixture = sweepFixture();
  const denominator = BigInt(PAYMENT_BINDING.bpsDenominator);
  const settled = BigInt(fixture.settle.settledAtomic);
  const recipientBps = fixture.recipients.reduce((sum, r) => sum + r.bps, 0);
  assert.equal(BigInt(recipientBps), denominator);
  const shares = fixture.recipients.map(
    (r) => (settled * BigInt(r.bps)) / denominator,
  );
  const dust = settled - shares.reduce((sum, share) => sum + share, 0n);
  assert.deepEqual(shares.map(String), ['140', '4']);
  assert.ok(dust > 0n, 'the pair carries token dust');
  assert.equal(dust, 1n);
  const swept = fixture.deltas.find(
    (delta) => delta.owner === fixture.programTreasuryOwner,
  );
  assert.equal(swept?.deltaAtomic, fixture.settle.settledAtomic);
  const refund = fixture.deltas.find((delta) => delta.owner === fixture.payer);
  const channel = fixture.deltas.find(
    (delta) => delta.owner === fixture.channel,
  );
  assert.equal(
    BigInt(refund?.deltaAtomic ?? '0') + settled,
    BigInt(fixture.open.depositAtomic),
  );
  assert.equal(channel?.deltaAtomic, `-${fixture.open.depositAtomic}`);
});

void test('the curated pair matches the raw finalized devnet transactions', async () => {
  const fixture = sweepFixture();
  const rawSettle = rawFixture('seal-distribute');
  assert.equal(rawSlot('open'), fixture.open.slot);
  assert.equal(rawSlot('seal-distribute'), fixture.settle.slot);
  assert.ok(fixture.open.slot < fixture.settle.slot);
  const open = decodeTransaction(
    rawFixture('open'),
    DEVNET_CHAIN.channelProgram,
  );
  assert.equal(open.undecodable, 0);
  const [openInstruction] = open.instructions;
  assert.equal(open.signature, fixture.open.signature);
  assert.equal(openInstruction?.kind, 'open');
  assert.equal(openInstruction?.channel, fixture.channel);
  assert.equal(openInstruction?.payer, fixture.payer);
  assert.equal(openInstruction?.mint, fixture.mint);
  assert.equal(
    openInstruction?.amountAtomic,
    BigInt(fixture.open.depositAtomic),
  );
  assert.deepEqual(
    openInstruction?.recipients,
    fixture.recipients.map((r) => ({ owner: r.owner, bps: r.bps })),
  );
  const settle = decodeTransaction(rawSettle, DEVNET_CHAIN.channelProgram);
  assert.equal(settle.undecodable, 0);
  assert.equal(settle.signature, fixture.settle.signature);
  const kinds = settle.instructions.map((entry) => entry.kind);
  assert.deepEqual(kinds, ['settle_and_seal', 'distribute']);
  assert.equal(
    settle.instructions[0]?.cumulativeAtomic,
    BigInt(fixture.settle.settledAtomic),
  );
  assert.deepEqual(
    settle.deltas.map((delta) => [
      delta.owner,
      delta.mint,
      String(delta.deltaAtomic),
    ]),
    fixture.deltas.map((delta) => [
      delta.owner,
      fixture.mint,
      delta.deltaAtomic,
    ]),
  );
  const owners = tokenBalanceOwners(rawSettle);
  for (const recipient of fixture.recipients) {
    assert.ok(
      !owners.includes(recipient.owner),
      `recipient ${recipient.owner} had no token account: its share was redirected`,
    );
    const recipientTokenAccount = await uptoTokenAccount(
      recipient.owner,
      fixture.mint,
      TOKEN_PROGRAM_ADDRESS,
    );
    assert.deepEqual(
      lamportsOf(rawSettle, recipientTokenAccount),
      [0, 0],
      `recipient token account of ${recipient.owner} never existed on chain`,
    );
  }
  const treasuryTokenAccount = await uptoTokenAccount(
    fixture.programTreasuryOwner,
    fixture.mint,
    TOKEN_PROGRAM_ADDRESS,
  );
  const transfers = batchTransfers(rawSettle);
  assert.equal(transfers.length, 4);
  const swept = transfers.filter(
    (transfer) => transfer.destination === treasuryTokenAccount,
  );
  assert.deepEqual(
    swept.map((transfer) => transfer.amount),
    ['140', '4', '1'],
  );
  const refund = transfers.filter(
    (transfer) => transfer.destination !== treasuryTokenAccount,
  );
  assert.deepEqual(
    refund.map((transfer) => transfer.amount),
    ['9855'],
  );
});

void test('the swept treasury and the redirected fee share anchor to the network resolution', () => {
  const fixture = sweepFixture();
  assert.equal(fixture.network, SOLANA_DEVNET_CAIP2);
  assert.equal(
    fixture.programTreasuryOwner,
    UPTO_PROGRAM.treasuryOwners.devnet,
  );
  const feeTreasury = gyblosFeeTreasury(SOLANA_DEVNET_CAIP2);
  const feeRecipient = fixture.recipients.find((r) => r.owner === feeTreasury);
  assert.ok(feeRecipient, 'the Gyblos fee treasury is a channel recipient');
  assert.notEqual(feeTreasury, fixture.programTreasuryOwner);
});
