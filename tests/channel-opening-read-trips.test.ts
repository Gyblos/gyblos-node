import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import type { Address } from '@solana/kit';
import type { BatchDepositPayload } from '@x402/svm';

import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';
import {
  batchSessionObserver,
  openBatchBuyerBackend,
  openBatchBuyerPool,
} from '@gyblos/payments-upto/batch-session';
import { PAYMENT_ERROR_CODES } from '@gyblos/protocol/constants';
import { PaymentError } from '@gyblos/protocol/payment';
import {
  OPENING_STATUS,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import { batchNativeFinancial } from './support/batch-native';
import { sessionNativeRpc } from './support/session-native-rpc';
import { OFFLINE_RPC_URL, REQUEST_ID, withRpc } from './support/unsent-opening';

const QUIET_MS = 50;
const live = () => new AbortController().signal;

function tripRecorder<T extends object>(rpc: T) {
  const trips: string[][] = [];
  let waiting: { method: string; release: () => void }[] = [];
  let quiet: NodeJS.Timeout | undefined;
  function parked(method: string) {
    return new Promise<void>((release) => {
      waiting.push({ method, release });
      clearTimeout(quiet);
      quiet = setTimeout(() => {
        const trip = waiting;
        waiting = [];
        trips.push(trip.map((read) => read.method).sort());
        for (const read of trip) read.release();
      }, QUIET_MS);
    });
  }
  const recorded = new Proxy(rpc, {
    get(target, name) {
      const read: unknown = Reflect.get(target, name);
      if (typeof name !== 'string' || typeof read !== 'function') return read;
      return (...args: unknown[]) => {
        const pending = Reflect.apply(read, target, args);
        return {
          send: async (config?: unknown) => {
            await parked(name);
            return pending.send(config);
          },
        };
      };
    },
  });
  return {
    rpc: recorded,
    async during<R>(work: () => Promise<R>) {
      trips.length = 0;
      const value = await work();
      return { value, trips: [...trips] };
    },
  };
}

async function openingRig(t: TestContext, lies: Record<string, unknown> = {}) {
  const now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const financial = await batchNativeFinancial(() => now, {
    buyerNodeId: '12'.repeat(32),
    sellerNodeId: '34'.repeat(32),
  });
  const seller = financial.seller();
  let sellerOpen = true;
  t.after(() => (sellerOpen ? seller.dispose() : undefined));
  await financial.buyer.dispose();
  const { terms, vm } = financial;
  const chain = sessionNativeRpc(vm).rpc;
  const info = {
    owner: terms.buyer,
    mint: terms.mint,
    state: 'initialized',
    tokenAmount: { amount: terms.depositAtomic },
  };
  const data = { program: 'spl-token', parsed: { type: 'account', info } };
  const wallet = { executable: false, owner: TOKEN_PROGRAM_ADDRESS, data };
  const honest = withRpc(chain, {
    getAccountInfo: (
      account: Address,
      config: Parameters<typeof chain.getAccountInfo>[1] & {
        encoding: string;
      },
    ) =>
      config.encoding === 'jsonParsed'
        ? { send: async () => ({ value: wallet }) }
        : chain.getAccountInfo(account, config),
  });
  const state = { lying: false };
  const recorder = tripRecorder(
    new Proxy(honest, {
      get: (target, name) =>
        Reflect.get(state.lying ? withRpc(target, lies) : target, name),
    }),
  );
  const options = {
    rpcUrl: OFFLINE_RPC_URL,
    rpc: recorder.rpc,
    payer: vm.payer,
    now: () => now,
  };
  const paths = batchPoolPathsIn({ GYBLOS_HOME: financial.root });
  const pool = await openBatchBuyerPool({
    paths,
    totalDepositAtomic: terms.depositAtomic,
    now: () => now,
    backend: async (channelPaths) =>
      openBatchBuyerBackend({ ...options, paths: channelPaths }),
  });
  t.after(() => pool.dispose());
  await pool.allocate(terms);
  await pool.begin(terms.sellerNodeId, REQUEST_ID);
  const buyer = await (await pool.backend(terms.sellerNodeId)).create(terms);
  t.after(() => buyer.dispose());
  const channelPaths = batchPoolChannelPaths(paths, terms.sellerNodeId);
  return {
    terms,
    state,
    buyer,
    observer: (changes: Partial<Parameters<typeof batchSessionObserver>[0]>) =>
      batchSessionObserver({
        ...options,
        terms,
        paths: channelPaths,
        ...changes,
      }),
    during: recorder.during,
    wallet: openBatchBuyerBackend({ ...options, paths: channelPaths }),
    async land() {
      const payload = await buyer.open();
      assert.equal(await buyer.openingRecovery!.claim(), true);
      await seller.open(payload);
      sellerOpen = false;
      await seller.dispose();
    },
  };
}

void test('the proof of an opening waits for three round trips, not one per read', async (t) => {
  const rig = await openingRig(t);
  await rig.land();
  const { value, trips } = await rig.during(() =>
    rig.buyer.openingRecovery!.status(live()),
  );
  assert.equal(value, OPENING_STATUS.PRESENT);
  assert.deepEqual(trips, [
    ['getEpochInfo', 'getGenesisHash'],
    ['getAccountInfo', 'getSignaturesForAddress'],
    ['getTransaction'],
  ]);
});

void test('a deposit that has not landed yet is reported without waiting for the transaction list sent with its account', async (t) => {
  const lies: Record<string, unknown> = {};
  const rig = await openingRig(t, lies);
  const opening = JSON.parse(await rig.buyer.open()) as BatchDepositPayload;
  rig.state.lying = true;
  const answers = {
    failed: async () => assert.fail('Synthetic RPC failure'),
    'never answered': () => new Promise<never>(() => {}),
  };
  for (const [name, send] of Object.entries(answers)) {
    lies.getSignaturesForAddress = () => ({ send });
    const { value, trips } = await rig.during(() =>
      rig.observer({}).opening(opening, live()),
    );
    assert.equal(value, false, name);
    assert.deepEqual(
      trips,
      [
        ['getEpochInfo', 'getGenesisHash'],
        ['getAccountInfo', 'getSignaturesForAddress'],
      ],
      name,
    );
  }
});

void test('the wallet balance is read together with the network check', async (t) => {
  const rig = await openingRig(t);
  const { value, trips } = await rig.during(() =>
    rig.wallet.availableBalance!(rig.terms, live()),
  );
  assert.equal(value, rig.terms.depositAtomic);
  assert.deepEqual(trips, [['getAccountInfo', 'getGenesisHash']]);
});

void test('the blockhash and the slot of a new opening are read together', async (t) => {
  const rig = await openingRig(t);
  const { trips } = await rig.during(() => rig.buyer.open());
  assert.deepEqual(trips, [['getLatestBlockhash', 'getSlot']]);
});

void test('a missing journal, or one with other terms, is refused before any chain read', async (t) => {
  const rig = await openingRig(t);
  await rig.land();
  const { channelId } = rig.buyer.snapshot();
  const absent = await mkdtemp(join(tmpdir(), 'gyb-absent-journal-'));
  const cases = {
    missing: { paths: batchSessionPathsIn({ GYBLOS_HOME: absent }, 'buyer') },
    'other terms': {
      terms: { ...rig.terms, expiresAt: rig.terms.expiresAt + 1 },
    },
  };
  for (const [name, changes] of Object.entries(cases)) {
    const { trips } = await rig.during(() =>
      assert.rejects(
        rig.observer(changes).status(channelId, live()),
        { code: SESSION_CODES.UNVERIFIED },
        name,
      ),
    );
    assert.deepEqual(trips, [], name);
  }
});

void test('another network is refused although the reads sent with its check answered, or failed first', async (t) => {
  const lies: Record<string, unknown> = {
    getGenesisHash: () => ({
      send: async () => {
        await delay(QUIET_MS);
        return 'wrong-network';
      },
    }),
  };
  const rig = await openingRig(t, lies);
  await rig.land();
  rig.state.lying = true;
  const refused = new PaymentError(PAYMENT_ERROR_CODES.UNTRUSTED_TERMS);
  const status = () => rig.buyer.openingRecovery!.status(live());
  const balance = () => rig.wallet.availableBalance!(rig.terms, live());
  await assert.rejects(status, { cause: refused });
  await assert.rejects(balance, refused);
  const failing = () => ({
    send: async () => assert.fail('Synthetic RPC failure'),
  });
  Object.assign(lies, { getEpochInfo: failing, getAccountInfo: failing });
  await assert.rejects(status, { cause: refused });
  await assert.rejects(balance, refused);
});
