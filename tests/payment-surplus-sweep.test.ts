import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { SOLANA_DEVNET_CAIP2 } from '@x402/svm';
import { UPTO_PROGRAM } from 'x402-upto-metered';

import { gyblosFeeTreasury } from '@gyblos/config/chain';
import { decodeTransaction } from '@gyblos/metrics-collector/chain/decode';
import { PAYMENT_BINDING } from '@gyblos/protocol/constants';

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
  if (typeof value !== 'string') throw new Error(`fixture: ${name} missing`);
  return value;
}

function numField(row: Map<string, unknown>, name: string): number {
  const value = row.get(name);
  if (typeof value !== 'number') throw new Error(`fixture: ${name} missing`);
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

void test('the curated pair matches the raw finalized devnet transactions', () => {
  const fixture = sweepFixture();
  assert.equal(rawSlot('open'), fixture.open.slot);
  assert.equal(rawSlot('seal-distribute'), fixture.settle.slot);
  assert.ok(fixture.open.slot < fixture.settle.slot);
  const open = decodeTransaction(rawFixture('open'));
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
  const settle = decodeTransaction(rawFixture('seal-distribute'));
  assert.equal(settle.signature, fixture.settle.signature);
  const kinds = settle.instructions.map((entry) => entry.kind);
  assert.deepEqual(kinds, ['settle_and_seal', 'distribute']);
  assert.equal(
    settle.instructions[0]?.cumulativeAtomic,
    BigInt(fixture.settle.settledAtomic),
  );
  assert.deepEqual(
    settle.deltas.map((delta) => [delta.owner, String(delta.deltaAtomic)]),
    fixture.deltas.map((delta) => [delta.owner, delta.deltaAtomic]),
  );
  for (const recipient of fixture.recipients)
    assert.ok(
      !settle.deltas.some((delta) => delta.owner === recipient.owner),
      `recipient ${recipient.owner} received nothing: its share was redirected`,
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
