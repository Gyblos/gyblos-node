import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { TestContext } from 'node:test';

import { getBase58Decoder } from '@solana/kit';

import {
  reconciledEligibility,
  reconcileOpeningAt,
  type CheckHeld,
  type ReleaseHeld,
  type ReleaseOpening,
} from '@gyblos/buyer/channel-observer';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import { createBuyerObservationRpc } from '@gyblos/payments-upto';
import {
  batchSessionObserver,
  createBatchBuyer,
  inspectBatchPool,
  openBatchBuyerPool,
  type BatchBuyerPool,
} from '@gyblos/payments-upto/batch-session';
import { OPENING_STATUS } from '@gyblos/protocol/payment-session';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { batchNativeFinancial } from './batch-native';
import { withOpenAccount } from './open-channel-account';
import { sessionNativeRpc } from './session-native-rpc';

export type Rig = Awaited<ReturnType<typeof batchNativeFinancial>>;
export type Rpc = Parameters<typeof batchSessionObserver>[0]['rpc'];
export type Records = Parameters<DiagnosticSink>[0][];

export const SYNTHETIC_SIGNATURE = getBase58Decoder().decode(
  new Uint8Array(64).fill(7),
);
export const OFFLINE_RPC_URL = 'http://127.0.0.1:9';

export function channelPaths(rig: Rig) {
  return batchPoolChannelPaths(
    batchPoolPathsIn({ GYBLOS_HOME: rig.root }),
    rig.terms.sellerNodeId,
  );
}

export const REQUEST_ID = '11'.repeat(16);

export async function neverLandedOpening(
  rig: Rig,
  now: number,
  held: BatchBuyerPool,
  expire = true,
) {
  const env = { GYBLOS_HOME: rig.root };
  const terms = rig.terms;
  await rig.buyer.dispose();
  await held.allocate(terms);
  await held.begin(terms.sellerNodeId, REQUEST_ID);
  const vm = rig.vm;
  const buyer = await createBatchBuyer({
    terms,
    paths: batchPoolChannelPaths(batchPoolPathsIn(env), terms.sellerNodeId),
    payer: vm.payer,
    now: () => now,
    hints: async () => ({
      blockhash: vm.hints().recentBlockhash,
      lastValidBlockHeight: vm.hints().lastValidBlockHeight,
      slot: vm.hints().recentSlot,
    }),
    openingStatus: async () => OPENING_STATUS.UNKNOWN,
  });
  try {
    await buyer.open();
    assert.equal(await buyer.openingRecovery!.claim(), true);
  } finally {
    await buyer.dispose();
  }
  if (expire) rig.vm.expire();
}

export function withRpc<T extends object>(
  rpc: T,
  methods: Record<string, unknown>,
): T {
  return new Proxy(rpc, {
    get: (target, name) =>
      typeof name === 'string' && Object.hasOwn(methods, name)
        ? methods[name]
        : Reflect.get(target, name),
  });
}

export function eligibility(
  rig: Rig,
  now: number,
  rpc: Rpc,
  records: Records,
  release: ReleaseOpening,
  releaseHeld?: ReleaseHeld,
  keysBlocked: () => Promise<boolean> = async () => false,
) {
  return reconciledEligibility(
    { GYBLOS_HOME: rig.root },
    {
      payer: rig.terms.buyer,
      network: rig.terms.network,
      mint: rig.terms.mint,
      nodeId: rig.terms.sellerNodeId,
      owner: rig.terms.owner,
    },
    () => now,
    (paths, terms, channelId, signal) =>
      batchSessionObserver({
        paths,
        terms,
        rpc,
        rpcUrl: OFFLINE_RPC_URL,
      }).status(channelId, signal),
    new AbortController().signal,
    reconcileOpeningAt({
      rpcUrl: OFFLINE_RPC_URL,
      rpc,
      diagnostics: (record) => records.push(record),
      release,
      releaseHeld,
      flights: new Map(),
    }),
    keysBlocked,
  );
}

export async function heldPool(rig: Rig, now: number) {
  return openBatchBuyerPool({
    paths: batchPoolPathsIn({ GYBLOS_HOME: rig.root }),
    totalDepositAtomic: '1000',
    now: () => now,
    backend: async () => assert.fail('No replacement backend'),
  });
}

export function reconciler(
  rpc: Rpc,
  release: ReleaseOpening,
  records: Records,
  retired?: () => ReadonlySet<string>,
  checkHeld?: CheckHeld,
) {
  return reconcileOpeningAt({
    rpcUrl: OFFLINE_RPC_URL,
    rpc,
    diagnostics: (record) => records.push(record),
    release,
    flights: new Map(),
    retired,
    checkHeld,
  });
}

export async function unsentRig(t: TestContext, expire = true) {
  const now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const rig = await batchNativeFinancial(() => now, {
    buyerNodeId: '12'.repeat(32),
    sellerNodeId: '34'.repeat(32),
  });
  t.after(() => rig.seller().dispose());
  const held = await heldPool(rig, now);
  t.after(() => held.dispose());
  await neverLandedOpening(rig, now, held, expire);
  const records: Records = [];
  const released: string[] = [];
  const release: ReleaseOpening = async (
    sellerNodeId,
    channelId,
    requestId,
  ) => {
    released.push(channelId);
    return held.resolve(sellerNodeId, undefined, channelId, requestId);
  };
  const pool = batchPoolPathsIn({ GYBLOS_HOME: rig.root });
  return {
    rig,
    held,
    local: sessionNativeRpc(rig.vm),
    records,
    released,
    release,
    pool,
    entries: await inspectBatchPool(pool, { includeLegacy: true }),
  };
}

export const RENT_FAILURE = { InsufficientFundsForRent: { account_index: 0 } };

export async function landedDeposit(
  rig: Awaited<ReturnType<typeof unsentRig>>,
) {
  const journal = JSON.parse(
    await readFile(channelPaths(rig.rig).state, 'utf8'),
  );
  const bytes = Buffer.from(journal.opening.deposit.transaction, 'base64');
  assert.equal(bytes[0], 2);
  bytes.fill(7, 1, 65);
  return {
    genesis: rig.rig.terms.network.slice('solana:'.length) + '111111111111',
    slot: BigInt(journal.hints.slot),
    wire: bytes.toString('base64'),
  };
}

export function answersOver(methods: Record<string, unknown>) {
  return async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body)) as {
      id: string;
      method: string;
    };
    const body = Object.hasOwn(methods, request.method)
      ? { jsonrpc: '2.0', id: request.id, result: methods[request.method] }
      : {
          jsonrpc: '2.0',
          id: request.id,
          error: { code: -32601, message: 'not answered by this test' },
        };
    return new Response(JSON.stringify(body), {
      headers: { 'content-type': 'application/json' },
    });
  };
}

export function failedDepositAnswers(
  deposit: Awaited<ReturnType<typeof landedDeposit>>,
  err: unknown,
) {
  return answersOver({
    getGenesisHash: deposit.genesis,
    getSignaturesForAddress: [
      {
        signature: SYNTHETIC_SIGNATURE,
        slot: Number(deposit.slot),
        err,
        memo: null,
        blockTime: null,
        confirmationStatus: 'finalized',
      },
    ],
    getTransaction: {
      slot: Number(deposit.slot),
      blockTime: null,
      transaction: [deposit.wire, 'base64'],
      meta: { err, preTokenBalances: [], postTokenBalances: [] },
    },
  });
}

export function rpcAnswering(
  deposit: Awaited<ReturnType<typeof landedDeposit>>,
  err: unknown,
) {
  return createBuyerObservationRpc(
    OFFLINE_RPC_URL,
    failedDepositAnswers(deposit, err),
  );
}

const LATER_TOP_UP = getBase58Decoder().decode(new Uint8Array(64).fill(9));

type SettlementRpc = NonNullable<Rpc>;

export function withLaterTopUp(
  rpc: SettlementRpc,
  channelId: string,
  mint: string,
  failing = false,
  missing?:
    | 'pre'
    | 'post'
    | 'owner'
    | 'mint'
    | 'channelKey'
    | 'missingErr'
    | 'invalidErr'
    | 'ownerSpace'
    | 'mintSpace'
    | 'contradiction'
    | 'invalidStatus'
    | 'replayedClose'
    | 'secondarySignature'
    | 'absentSignature',
  replayed?: (signature: string) => void,
  held = true,
): SettlementRpc {
  let close: Parameters<SettlementRpc['getTransaction']>[0] | undefined;
  const topUp = {
    meta: {
      err: null,
      preTokenBalances: [
        {
          accountIndex: 1,
          mint,
          owner: channelId,
          uiTokenAmount: { amount: '0' },
        },
      ],
      postTokenBalances: [
        {
          accountIndex: 1,
          mint,
          owner: channelId,
          uiTokenAmount: { amount: '500000' },
        },
      ],
    },
    transaction: {
      signatures: [LATER_TOP_UP],
      message: { accountKeys: [channelId] },
    },
  };
  return new Proxy(held ? withOpenAccount(rpc, channelId) : rpc, {
    get: (target, name) => {
      if (name === 'getSignaturesForAddress')
        return (
          ...args: Parameters<SettlementRpc['getSignaturesForAddress']>
        ) => ({
          send: async () => {
            const rows = await target.getSignaturesForAddress(...args).send();
            const [newest] = rows;
            close = newest?.signature;
            return newest
              ? [{ ...newest, signature: LATER_TOP_UP }, ...rows]
              : rows;
          },
        });
      if (name === 'getTransaction')
        return (...args: Parameters<SettlementRpc['getTransaction']>) => ({
          send: async () => {
            if (args[0] !== LATER_TOP_UP)
              return target.getTransaction(...args).send();
            if (failing) assert.fail('synthetic later read failure');
            if (
              missing === 'replayedClose' ||
              missing === 'secondarySignature' ||
              missing === 'absentSignature'
            ) {
              assert.ok(close);
              const found = await target.getTransaction(close, args[1]).send();
              assert.ok(found);
              assert.equal(found.transaction.signatures[0], close);
              if (missing === 'secondarySignature')
                Reflect.set(found.transaction, 'signatures', [
                  close,
                  LATER_TOP_UP,
                ]);
              if (missing === 'absentSignature')
                Reflect.deleteProperty(found.transaction, 'signatures');
              replayed?.(close);
              return found;
            }
            if (missing && missing !== 'pre' && missing !== 'post') {
              const after = topUp.meta.postTokenBalances[0]!;
              if (missing === 'owner' || missing === 'mint')
                Reflect.deleteProperty(after, missing);
              if (missing === 'ownerSpace') after.owner += ' ';
              if (missing === 'mintSpace') after.mint = ' ' + mint;
              if (missing === 'channelKey')
                topUp.transaction.message.accountKeys = [mint];
              if (missing === 'missingErr')
                Reflect.deleteProperty(topUp.meta, 'err');
              if (missing === 'invalidErr')
                Reflect.set(topUp.meta, 'err', false);
              if (missing === 'contradiction')
                Reflect.set(topUp.meta, 'err', {
                  InstructionError: [0, { Custom: 1 }],
                });
              if (missing === 'invalidStatus')
                Reflect.set(topUp.meta, 'status', { Err: 'BlockhashNotFound' });
              after.uiTokenAmount.amount = '25';
              return topUp;
            }
            if (missing)
              return {
                ...topUp,
                meta: {
                  err: null,
                  preTokenBalances: missing === 'pre' ? null : [],
                  postTokenBalances: missing === 'post' ? null : [],
                },
              };
            return topUp;
          },
        });
      return Reflect.get(target, name);
    },
  });
}
