import assert from 'node:assert/strict';
import test from 'node:test';

import {
  address,
  generateKeyPairSigner,
  getAddressEncoder,
  getCompiledTransactionMessageDecoder,
  getProgramDerivedAddress,
  getSignatureFromTransaction,
  getTransactionDecoder,
  getU64Encoder,
  getUtf8Encoder,
  type Address,
  type KeyPairSigner,
  type Signature,
} from '@solana/kit';
import { SOLANA_DEVNET_CAIP2, type FacilitatorSvmSigner } from '@x402/svm';
import { UPTO_CHANNEL_ACCOUNT, UPTO_PROGRAM } from 'x402-upto-metered';

import {
  createSellerRentReclaimer,
  type SellerRentFailure,
  type SellerRentRecovery,
  type SellerRentRpc,
} from '@gyblos/payments-upto/batch-rent-reclaim';

const PROGRAM = UPTO_PROGRAM.id;
const { DISTRIBUTED, OPEN, SEALED, CLOSING } = UPTO_CHANNEL_ACCOUNT.statuses;
const RENT = 2_672_640n;
const FEE = 5_000n;
const FEE_PAYER_BALANCE = 1_000_000_000n;
const BLOCKHASH = '11111111111111111111111111111111';
const CURRENT_SLOT = 1_601n;

const addressBytes = (value: Address) => getAddressEncoder().encode(value);
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const newAddress = async () => (await generateKeyPairSigner()).address;

interface ChannelFixture {
  status: number;
  openSlot: bigint;
  rentPayer?: Address;
}

interface Row {
  pubkey: Address;
  account: { owner: Address; data: [string, string] };
}

async function channelRow(feePayer: Address, fixture: ChannelFixture): Promise<Row> {
  const payer = await newAddress();
  const authorizedSigner = await newAddress();
  const mint = await newAddress();
  const salt = 7n;
  const [channelId] = await getProgramDerivedAddress({
    programAddress: address(PROGRAM),
    seeds: [
      getUtf8Encoder().encode('channel'),
      addressBytes(payer),
      addressBytes(feePayer),
      addressBytes(mint),
      addressBytes(authorizedSigner),
      getU64Encoder().encode(salt),
      getU64Encoder().encode(fixture.openSlot),
    ],
  });
  const bytes = new Uint8Array(256);
  bytes[0] = 1;
  bytes[1] = 1;
  bytes[2] = 255;
  bytes[3] = fixture.status;
  const view = new DataView(bytes.buffer);
  view.setBigUint64(4, salt, true);
  view.setBigUint64(12, 1_000_000n, true);
  bytes.set(addressBytes(payer), 88);
  bytes.set(addressBytes(feePayer), 120);
  bytes.set(addressBytes(authorizedSigner), 152);
  bytes.set(addressBytes(mint), 184);
  bytes.set(addressBytes(fixture.rentPayer ?? feePayer), 216);
  view.setBigUint64(248, fixture.openSlot, true);
  return {
    pubkey: channelId,
    account: { owner: address(PROGRAM), data: [base64(bytes), 'base64'] },
  };
}

const decode = (wire: string) =>
  getTransactionDecoder().decode(Buffer.from(wire, 'base64'));

function reclaimsIn(wire: string) {
  const message = getCompiledTransactionMessageDecoder().decode(
    decode(wire).messageBytes,
  );
  const channels = message.instructions
    .filter(
      (instruction) =>
        message.staticAccounts[instruction.programAddressIndex] === PROGRAM &&
        instruction.data?.[0] === UPTO_PROGRAM.discriminators.RECLAIM,
    )
    .map((instruction) =>
      String(message.staticAccounts[instruction.accountIndices![0]!]),
    );
  return { channels, instructions: message.instructions.length };
}

interface Chain {
  slot: bigint;
  rows: Map<string, Row>;
  refused: Set<string>;
  unconfirmed: boolean;
  blockhashFails: boolean;
  receiptFails: boolean;
  scanFails: boolean;
  sent: { signature: Signature; channels: string[]; instructions: number }[];
  scans: unknown[][];
}

function chainDouble(feePayer: Address, rows: Row[] = []) {
  const chain: Chain = {
    slot: CURRENT_SLOT,
    rows: new Map(rows.map((row) => [String(row.pubkey), row])),
    refused: new Set(),
    unconfirmed: false,
    blockhashFails: false,
    receiptFails: false,
    scanFails: false,
    sent: [],
    scans: [],
  };
  const rpc: SellerRentRpc = {
    getSlot: () => ({ send: async () => chain.slot }),
    getLatestBlockhash: () => ({
      send: async () => {
        if (chain.blockhashFails) throw new Error('blockhash unavailable');
        return {
          value: { blockhash: BLOCKHASH, lastValidBlockHeight: 1_000n },
        };
      },
    }),
    sendTransaction: (wire) => ({
      send: async () => {
        const signature = getSignatureFromTransaction(decode(wire));
        chain.sent.push({ signature, ...reclaimsIn(wire) });
        return signature;
      },
    }),
    getSignatureStatuses: (signatures) => ({
      send: async () => ({
        value: signatures.map((signature) => {
          if (chain.unconfirmed) return null;
          const entry = chain.sent.find((sent) => sent.signature === signature);
          const refused = entry?.channels.some((channel) =>
            chain.refused.has(channel),
          );
          if (!refused)
            for (const channel of entry?.channels ?? []) chain.rows.delete(channel);
          return {
            err: refused ? { InstructionError: [0, 'Custom'] } : null,
            confirmationStatus: 'confirmed' as const,
            slot: chain.slot,
          };
        }),
      }),
    }),
    getTransaction: (signature) => ({
      send: async () => {
        if (chain.receiptFails) throw new Error('receipt unavailable');
        const entry = chain.sent.find((sent) => sent.signature === signature);
        const reclaimed = BigInt(entry?.channels.length ?? 0);
        return {
          meta: {
            fee: FEE,
            preBalances: [FEE_PAYER_BALANCE, 0n],
            postBalances: [FEE_PAYER_BALANCE + reclaimed * RENT - FEE, 0n],
          },
        };
      },
    }),
  };
  const facilitator: Pick<FacilitatorSvmSigner, 'getProgramAccounts'> = {
    getProgramAccounts: async (_network, _program, config) => {
      chain.scans.push([...config.filters!]);
      if (chain.scanFails) throw new Error('scan unavailable');
      return [...chain.rows.values()];
    },
  };
  return { chain, rpc, facilitator };
}

const noSleep = async () => {};

function reclaimer(
  feePayer: KeyPairSigner,
  double: ReturnType<typeof chainDouble>,
  options: {
    record?: (recovery: SellerRentRecovery) => Promise<void>;
    maxTxsPerSweep?: number;
  } = {},
) {
  const recoveries: SellerRentRecovery[] = [];
  const failures: SellerRentFailure[] = [];
  const sweeper = createSellerRentReclaimer({
    rpc: double.rpc,
    facilitator: double.facilitator,
    feePayer,
    network: SOLANA_DEVNET_CAIP2,
    sleep: noSleep,
    record: async (recovery) => {
      recoveries.push(recovery);
      await options.record?.(recovery);
    },
    report: (failure) => failures.push(failure),
    maxTxsPerSweep: options.maxTxsPerSweep,
  });
  return { sweeper, recoveries, failures };
}

void test('a sweep reclaims only this seller’s distributed channels past the open-slot window', async () => {
  const feePayer = await generateKeyPairSigner();
  const other = await newAddress();
  const rows = [
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 100n }),
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 101n }),
    await channelRow(feePayer.address, { status: OPEN, openSlot: 100n }),
    await channelRow(feePayer.address, { status: SEALED, openSlot: 100n }),
    await channelRow(feePayer.address, { status: CLOSING, openSlot: 100n }),
    await channelRow(feePayer.address, {
      status: DISTRIBUTED,
      openSlot: 100n,
      rentPayer: other,
    }),
  ];
  const double = chainDouble(feePayer.address, rows);
  const { sweeper, recoveries, failures } = reclaimer(feePayer, double);
  const result = await sweeper.sweep();
  const sent = double.chain.sent.flatMap((tx) => tx.channels);
  assert.deepEqual(
    [...sent].sort(),
    [String(rows[0]!.pubkey), String(rows[1]!.pubkey)].sort(),
  );
  assert.deepEqual(result, { reclaimed: 2, lamports: 2n * RENT, abandoned: 0 });
  assert.deepEqual(recoveries, [{ lamports: 2n * RENT, channels: 2 }]);
  assert.deepEqual(failures, []);
  assert.deepEqual(double.chain.scans[0], [
    { dataSize: 256n },
    { memcmp: { bytes: feePayer.address, encoding: 'base58', offset: 216n } },
  ]);
});

void test('each reclaim transaction holds at most sixteen channels and only reclaim instructions', async () => {
  const feePayer = await generateKeyPairSigner();
  const rows = await Promise.all(
    Array.from({ length: 37 }, () =>
      channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
    ),
  );
  const double = chainDouble(feePayer.address, rows);
  const { sweeper } = reclaimer(feePayer, double);
  const result = await sweeper.sweep();
  const sizes = double.chain.sent.map((tx) => tx.channels.length);
  assert.deepEqual(sizes, [16, 16, 5]);
  for (const tx of double.chain.sent)
    assert.equal(tx.instructions, tx.channels.length);
  assert.equal(result.reclaimed, 37);
});

void test('a sweep sends no more transactions than its budget, and the next sweep takes the rest', async () => {
  const feePayer = await generateKeyPairSigner();
  const rows = await Promise.all(
    Array.from({ length: 37 }, () =>
      channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
    ),
  );
  const double = chainDouble(feePayer.address, rows);
  const { sweeper } = reclaimer(feePayer, double, { maxTxsPerSweep: 2 });
  assert.equal((await sweeper.sweep()).reclaimed, 32);
  assert.equal(double.chain.sent.length, 2);
  assert.equal((await sweeper.sweep()).reclaimed, 5);
  assert.equal(double.chain.sent.length, 3);
});

void test('an unconfirmed reclaim is neither counted nor reported, and the channel is still there next sweep', async () => {
  const feePayer = await generateKeyPairSigner();
  const rows = [
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
  ];
  const double = chainDouble(feePayer.address, rows);
  double.chain.unconfirmed = true;
  const { sweeper, recoveries, failures } = reclaimer(feePayer, double);
  assert.deepEqual(await sweeper.sweep(), { reclaimed: 0, lamports: 0n, abandoned: 0 });
  assert.equal(double.chain.sent.length, 1);
  assert.deepEqual(recoveries, []);
  assert.deepEqual(failures, []);
  double.chain.unconfirmed = false;
  assert.equal((await sweeper.sweep()).reclaimed, 2);
});

void test('a refused batch is split until the refused channel stands alone, and it is abandoned after three sweeps', async () => {
  const feePayer = await generateKeyPairSigner();
  const good1 = await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n });
  const poison = await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n });
  const good2 = await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n });
  const double = chainDouble(feePayer.address, [good1, poison, good2]);
  double.chain.refused.add(String(poison.pubkey));
  const { sweeper, failures } = reclaimer(feePayer, double);
  assert.equal((await sweeper.sweep()).reclaimed, 2);
  const first = double.chain.sent.map((tx) => tx.channels.length);
  assert.deepEqual(first, [3, 1, 2, 1, 1]);
  assert.deepEqual(
    failures.map((failure) => failure.phase),
    ['reclaim'],
  );
  assert.equal((await sweeper.sweep()).reclaimed, 0);
  const third = await sweeper.sweep();
  assert.deepEqual(third, { reclaimed: 0, lamports: 0n, abandoned: 1 });
  assert.deepEqual(
    failures.map((failure) => failure.phase),
    ['reclaim', 'reclaim', 'reclaim', 'abandon'],
  );
  const before = double.chain.sent.length;
  assert.deepEqual(await sweeper.sweep(), { reclaimed: 0, lamports: 0n, abandoned: 0 });
  assert.equal(double.chain.sent.length, before);
});

void test('a scan the RPC refuses is reported as a scan failure and sends nothing', async () => {
  const feePayer = await generateKeyPairSigner();
  const double = chainDouble(feePayer.address, [
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
  ]);
  double.chain.scanFails = true;
  const { sweeper, failures } = reclaimer(feePayer, double);
  assert.deepEqual(await sweeper.sweep(), { reclaimed: 0, lamports: 0n, abandoned: 0 });
  assert.equal(double.chain.sent.length, 0);
  assert.deepEqual(
    failures.map((failure) => failure.phase),
    ['scan'],
  );
});

void test('a blockhash the RPC cannot give stops the sweep with one reclaim failure', async () => {
  const feePayer = await generateKeyPairSigner();
  const double = chainDouble(feePayer.address, [
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
  ]);
  double.chain.blockhashFails = true;
  const { sweeper, failures } = reclaimer(feePayer, double);
  assert.equal((await sweeper.sweep()).reclaimed, 0);
  assert.equal(double.chain.sent.length, 0);
  assert.deepEqual(
    failures.map((failure) => failure.phase),
    ['reclaim'],
  );
});

void test('an accounting failure keeps the reclaim, is reported as a record failure, and the sweep goes on', async () => {
  const feePayer = await generateKeyPairSigner();
  const double = chainDouble(feePayer.address, [
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
  ]);
  const { sweeper, failures } = reclaimer(feePayer, double, {
    record: async () => {
      throw new Error('disk full');
    },
  });
  assert.equal((await sweeper.sweep()).reclaimed, 1);
  assert.deepEqual(
    failures.map((failure) => failure.phase),
    ['record'],
  );
  assert.equal(double.chain.rows.size, 0);
});

void test('an unreadable receipt keeps the channel count and reports a record failure without an amount', async () => {
  const feePayer = await generateKeyPairSigner();
  const double = chainDouble(feePayer.address, [
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
  ]);
  double.chain.receiptFails = true;
  const { sweeper, recoveries, failures } = reclaimer(feePayer, double);
  assert.deepEqual(await sweeper.sweep(), { reclaimed: 2, lamports: 0n, abandoned: 0 });
  assert.deepEqual(recoveries, [{ lamports: 0n, channels: 2 }]);
  assert.deepEqual(
    failures.map((failure) => failure.phase),
    ['record'],
  );
});

void test('an aborted sweep sends nothing', async () => {
  const feePayer = await generateKeyPairSigner();
  const double = chainDouble(feePayer.address, [
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
  ]);
  const { sweeper } = reclaimer(feePayer, double);
  const controller = new AbortController();
  controller.abort();
  assert.deepEqual(await sweeper.sweep(controller.signal), {
    reclaimed: 0,
    lamports: 0n,
    abandoned: 0,
  });
  assert.equal(double.chain.sent.length, 0);
});
