import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setImmediate as settled } from 'node:timers/promises';

import { address } from '@solana/kit';
import { SOLANA_TESTNET_CAIP2, type FacilitatorSvmSigner } from '@x402/svm';
import {
  distributeInstruction,
  reclaimInstruction,
  requestCloseInstruction,
  sealInstruction,
} from 'x402-upto-metered';

import { batchSessionPathsIn, PROTOCOL_FEE } from '@gyblos/config';
import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';
import {
  openBatchBuyerBackend,
  openBatchSellerBackend,
} from '@gyblos/payments-upto/batch-session';
import { paymentSplits } from '@gyblos/protocol/payment-binding';
import {
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { nativeVm } from '../support/paid-native-vm';
import { sessionNativeRpc } from '../support/session-native-rpc';

const GRACE_SECONDS = 900;
const CHARGE = '40';

const { UNAVAILABLE, CLOSED, UNVERIFIED } = SESSION_CODES;
const ENDED = { state: SESSION_STATES.CLOSING, code: CLOSED };
const POLLED = {
  sealed: ENDED,
  distributed: ENDED,
  missing: { state: SESSION_STATES.OPEN, code: UNAVAILABLE },
};
const LOCAL = ['getAddresses', 'getSigner', 'signTransaction'];
type Exit = keyof typeof POLLED;

function interruptible<T extends object>(target: T, down: () => boolean): T {
  const check = () => {
    if (down()) throw new Error('Synthetic RPC outage');
  };
  return new Proxy(target, {
    get(source, name) {
      const member: unknown = Reflect.get(source, name);
      if (typeof member !== 'function' || LOCAL.includes(String(name)))
        return member;
      return (...args: unknown[]) => {
        const answer: unknown = Reflect.apply(member, source, args);
        if (answer instanceof Promise)
          return answer.then((value: unknown) => {
            check();
            return value;
          });
        assert.ok(answer && typeof answer === 'object' && 'send' in answer);
        const { send } = answer;
        assert.ok(typeof send === 'function');
        return {
          send: async (...config: unknown[]) => {
            check();
            return Reflect.apply(send, answer, config);
          },
        };
      };
    },
  });
}

async function outageRig(t: TestContext) {
  let now = 1_800_000_000_000;
  let outage = false;
  let accountsDown = false;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const vm = await nativeVm(() => now, SOLANA_TESTNET_CAIP2);
  const chain = sessionNativeRpc(vm);
  const root = await mkdtemp(join(tmpdir(), 'gyb-seller-outage-grace-'));
  const terms: PaymentSessionTerms = {
    buyer: vm.payer.address,
    buyerNodeId: '12'.repeat(32),
    owner: vm.seller.address,
    sellerNodeId: '34'.repeat(32),
    network: vm.network,
    mint: vm.mint.address,
    payTo: vm.seller.address,
    feePayer: vm.feePayer.address,
    authorizer: vm.authorizer.address,
    treasury: vm.fee.address,
    protocolFeeBps: PROTOCOL_FEE.bps,
    depositAtomic: '1000',
    expiresAt: now + 3_600_000,
    withdrawDelaySeconds: GRACE_SECONDS,
  };
  const base = { rpcUrl: 'http://127.0.0.1:9', now: () => now };
  const buyer = await openBatchBuyerBackend({
    ...base,
    rpc: chain.rpc,
    paths: batchSessionPathsIn({ GYBLOS_HOME: root }, 'buyer'),
    payer: vm.payer,
  }).create(terms);
  t.after(buyer.dispose);
  const payload = await buyer.open();
  const signer: FacilitatorSvmSigner = interruptible(
    vm.signer,
    () => outage || accountsDown,
  );
  const backend = openBatchSellerBackend({
    ...base,
    rpc: interruptible(chain.rpc, () => outage),
    paths: batchSessionPathsIn({ GYBLOS_HOME: root }, 'seller'),
    feePayer: vm.feePayer,
    authorizer: vm.authorizer,
    signer,
  });
  let seller = await backend.create(terms, payload);
  t.after(() => seller.dispose());
  await seller.open(payload);
  const channelId = address(buyer.snapshot().channelId);
  const request = (index: number) => ({
    requestId: index.toString(16).padStart(32, '0'),
    requestDigest: index.toString(16).padStart(64, '0'),
    maxAtomic: '200',
  });
  const advance = (seconds: number) => {
    now += seconds * 1000;
    vm.time(Math.floor(now / 1000));
  };
  return {
    seller: () => seller,
    async restart() {
      await seller.dispose();
      seller = await backend.create(terms);
    },
    async serve(index: number) {
      const asked = request(index);
      await buyer.begin(asked);
      await seller.reserve(asked, terms.buyerNodeId);
      const bill = await seller.finish(asked.requestId, CHARGE);
      const voucher = await buyer.approve(bill, CHARGE);
      await seller.accept(bill, voucher, terms.buyerNodeId);
      await buyer.acknowledge(asked.requestId);
    },
    async exitDuringOutage(end: Exit) {
      await vm.send([requestCloseInstruction(vm.payer, channelId)]);
      outage = true;
      await assert.rejects(seller.tick());
      advance(GRACE_SECONDS + 1);
      await vm.send([sealInstruction(channelId)]);
      if (end !== 'sealed')
        await vm.send([
          await distributeInstruction({
            channelId,
            payer: terms.buyer,
            payee: terms.feePayer,
            rentPayer: terms.feePayer,
            mint: terms.mint,
            tokenProgram: TOKEN_PROGRAM_ADDRESS,
            network: terms.network,
            splits: paymentSplits(terms),
          }),
        ]);
      if (end === 'missing') {
        vm.expire();
        await vm.send([reclaimInstruction(channelId, terms.feePayer)]);
        assert.equal(await vm.accountInfo(channelId, vm.network), null);
      }
      await assert.rejects(seller.tick());
      advance(1);
    },
    recover(only?: 'without accounts') {
      outage = false;
      accountsDown = only !== undefined;
    },
    async refuses(code: string, reason: string) {
      const before = seller.snapshot();
      const sends = vm.sends();
      await assert.rejects(
        seller.reserve(request(2), terms.buyerNodeId),
        { code },
        reason,
      );
      assert.deepEqual(seller.snapshot(), before, reason);
      assert.equal(before.cumulativeAtomic, CHARGE, reason);
      assert.equal(before.reservedAtomic, '0', reason);
      assert.equal(vm.sends(), sends, reason);
    },
    async poll() {
      const sends = vm.sends();
      await seller.tick().catch((error: unknown) => {
        assert.ok(error instanceof PaymentSessionError);
      });
      await settled();
      assert.equal(vm.sends(), sends);
    },
  };
}

async function gone(t: TestContext, end: Exit) {
  const rig = await outageRig(t);
  await rig.serve(1);
  assert.equal(await rig.seller().tick(), undefined);
  await rig.exitDuringOutage(end);
  return rig;
}

for (const end of ['sealed', 'distributed', 'missing'] as const) {
  void test(`a seller back from an outage longer than the grace period refuses work on a ${end} channel`, async (t) => {
    const rig = await gone(t, end);
    await rig.refuses(UNAVAILABLE, 'during the outage');
    rig.recover();
    await rig.refuses(UNAVAILABLE, 'before the first poll');
    for (const poll of ['first', 'second']) {
      await rig.poll();
      assert.equal(rig.seller().snapshot().state, POLLED[end].state);
      await rig.refuses(POLLED[end].code, `after the ${poll} poll`);
    }
  });

  void test(`a seller whose RPC answers again but not for its cached accounts refuses work on a ${end} channel`, async (t) => {
    const rig = await gone(t, end);
    rig.recover('without accounts');
    await rig.poll();
    await rig.refuses(
      POLLED[end].code,
      'after a poll whose account refresh failed',
    );
    rig.recover();
    await rig.refuses(POLLED[end].code, 'once the accounts can be read');
  });

  void test(`a seller restarted during an outage longer than the grace period refuses work on a ${end} channel`, async (t) => {
    const rig = await gone(t, end);
    await assert.rejects(rig.restart());
    rig.recover();
    await rig.restart();
    await rig.refuses(UNVERIFIED, 'before the first poll');
    await rig.poll();
    await rig.refuses(
      end === 'missing' ? UNVERIFIED : CLOSED,
      'after the first poll',
    );
  });
}
