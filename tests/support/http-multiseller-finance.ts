// Independent parent-owned simulated ledger and real private SDK journals; no RPC or transaction submission.
import assert from 'node:assert/strict';

import type { KeyPairSigner } from '@solana/kit';
import { isBatchFacilitatorPayload, isBatchPayload } from '@x402/svm';
import { signBatchVoucher } from '@x402/svm/batch-settlement/client';

import {
  batchPoolPathsIn,
  batchSessionPathsIn,
  DEVNET,
  DEVNET_GYBLOS_TREASURY,
  PROTOCOL_FEE,
} from '@gyblos/config';
import type { SellerPayments } from '@gyblos/node/chain-payments';
import { roleSigner, type RoleConfig } from '@gyblos/node/roles';
import type {
  BuyerSessionBackend,
  SellerSessionBackend,
} from '@gyblos/node/session-backend';
import {
  BATCH_CHANNEL_STATUS,
  createBatchBuyer,
  createBatchSeller,
  inspectBatchSession,
  openBatchBuyerPool,
  renewBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { matchBatchTerms } from '@gyblos/protocol/batch-channel';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { controlObject } from '@gyblos/protocol/control-validation';
import {
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
  type PaymentSessionTerms,
  type SessionSettlement,
} from '@gyblos/protocol/payment-session';

import { CHANNEL_OPEN, channelReads } from './channel-status';
import {
  HTTP_MULTI_METHODS,
  type HttpMultiMethod,
} from './http-multiseller-constants';
import type { HttpMultiIpc } from './http-multiseller-ipc';
import { observedSettlement } from './settlement-observation';
import { singleBuyerRegistry } from './single-buyer-registry';

export function httpMultiLedger(payer: KeyPairSigner) {
  const opened = new Map<string, { seller: string; deposit: bigint }>();
  const settled = new Map<string, SessionSettlement>();
  const advanced = new Set<string>();
  const calls: { seller: string; type: string; channel: string; at: number }[] =
    [];
  const visibleAt = new Map<string, number>();
  const poolVisibleAt = new Map<string, number>();
  let settlementDelayMs = 0;
  let poolDelayMs = 0;
  const shown = (id: string) => (visibleAt.get(id) ?? 0) <= Date.now();
  const poolShown = (id: string) =>
    shown(id) && (poolVisibleAt.get(id) ?? 0) <= Date.now();
  const observe = async (id: string) =>
    shown(id) ? settled.get(id) : undefined;
  let poolHold: (() => Promise<void>) | undefined;
  let proven = false;
  const afterKeyProof = async () => {
    if (!proven || !poolHold) return;
    const hold = poolHold;
    poolHold = undefined;
    await hold();
  };
  const backend = async (
    paths: ReturnType<typeof batchSessionPathsIn>,
  ): Promise<BuyerSessionBackend> => ({
    inspect: () => inspectBatchSession(paths),
    observe: async (id) => {
      const settlement = await observedSettlement(
        paths,
        poolShown(id) ? settled.get(id) : undefined,
      );
      await afterKeyProof();
      return settlement;
    },
    renew: (expectedChannelId, terms, switchSeller, retire, pooled) =>
      switchSeller
        ? Promise.reject(new PaymentSessionError(SESSION_CODES.BINDING))
        : renewBatchSession({
            paths,
            expectedChannelId,
            terms,
            retire,
            pooled,
            now: Date.now,
            observe: (id) => observedSettlement(paths, settled.get(id)),
          }),
    create: (terms) =>
      createBatchBuyer({
        terms,
        paths,
        payer,
        now: Date.now,
        hints: async () => ({
          blockhash: '11111111111111111111111111111111',
          lastValidBlockHeight: '1000',
          slot: '1',
        }),
      }),
  });
  return {
    calls,
    settled,
    advanced,
    observe,
    async keyObserve(id: string) {
      const settlement = await observe(id);
      if (settlement) proven = true;
      return settlement;
    },
    holdPoolAfterKeyProof(hold: () => Promise<void>) {
      poolHold = hold;
    },
    delaySettlements(ms: number) {
      settlementDelayMs = ms;
    },
    delayPoolSettlements(ms: number) {
      poolDelayMs = ms;
    },
    observeChannel: async (
      _paths: ReturnType<typeof batchSessionPathsIn>,
      terms: PaymentSessionTerms,
      id: string,
    ) => {
      const opening = opened.get(id);
      assert.equal(opening?.seller, terms.sellerNodeId);
      assert.equal(opening?.deposit, BigInt(terms.depositAtomic));
      await afterKeyProof();
      if (settled.has(id) && poolShown(id)) return SESSION_STATES.CLOSED;
      return advanced.has(id)
        ? BATCH_CHANNEL_STATUS.ADVANCED
        : SESSION_STATES.OPEN;
    },
    async handle(method: HttpMultiMethod, params: unknown) {
      if (method === HTTP_MULTI_METHODS.OBSERVE) {
        assert.equal(typeof params, 'string');
        return observe(String(params));
      }
      if (method === HTTP_MULTI_METHODS.OPENED) {
        assert.equal(typeof params, 'string');
        return opened.has(String(params));
      }
      const row = controlObject(params, ['terms', 'payload']);
      const terms = matchBatchTerms(row.terms, row.terms);
      assert.equal(terms.buyer, payer.address);
      const payload = row.payload;
      assert.ok(
        (isBatchPayload(payload) || isBatchFacilitatorPayload(payload)) &&
          'voucher' in payload &&
          payload.voucher,
      );
      const voucher = payload.voucher;
      const expected = await signBatchVoucher(payer, {
        channelId: voucher.channelId,
        maxClaimableAmount: BigInt(voucher.maxClaimableAmount),
        expiresAt: voucher.expiresAt,
      });
      const valid = voucher.signature === expected.signature;
      if (method === HTTP_MULTI_METHODS.VERIFY)
        return { isValid: valid, payer: terms.buyer };
      assert.equal(method, HTTP_MULTI_METHODS.SETTLE);
      assert.ok(valid);
      const id = voucher.channelId;
      if (payload.type === 'deposit') {
        assert.equal(voucher.maxClaimableAmount, '0');
        assert.ok(!opened.has(id));
        opened.set(id, {
          seller: terms.sellerNodeId,
          deposit: BigInt(terms.depositAtomic),
        });
      } else {
        const original = opened.get(id);
        assert.ok(original);
        assert.equal(original.seller, terms.sellerNodeId);
        assert.ok(
          BigInt(voucher.maxClaimableAmount) <= original.deposit &&
            !settled.has(id),
        );
        settled.set(id, {
          channelId: id,
          chargedAtomic: voucher.maxClaimableAmount,
          refundedAtomic: String(
            original.deposit - BigInt(voucher.maxClaimableAmount),
          ),
          transaction: `synthetic${id}`,
        });
        visibleAt.set(id, Date.now() + settlementDelayMs);
        poolVisibleAt.set(id, Date.now() + settlementDelayMs + poolDelayMs);
      }
      calls.push({
        seller: terms.sellerNodeId,
        type: payload.type,
        channel: id,
        at: Date.now(),
      });
      return {
        success: true,
        transaction:
          payload.type === 'deposit' ? `syntheticOpen${id}` : `synthetic${id}`,
        network: DEVNET,
        payer: terms.buyer,
      };
    },
    pool: async (_role: unknown, totalDepositAtomic: string | undefined) =>
      openBatchBuyerPool({
        paths: batchPoolPathsIn(process.env),
        ...(totalDepositAtomic !== undefined && { totalDepositAtomic }),
        now: Date.now,
        backend,
      }),
  };
}
export async function httpMultiSellerPayments(
  role: RoleConfig,
  buyerNodeId: string,
  ipc: HttpMultiIpc,
  ack: () => boolean,
): Promise<SellerPayments> {
  assert.ok(
    role.role === P2P_ROLES.SELLER &&
      role.payTo &&
      role.facilitator &&
      role.authorizer,
  );
  const paths = batchSessionPathsIn(process.env, P2P_ROLES.SELLER);
  const authorizer = await roleSigner(P2P_ROLES.SELLER, 'authorizer');
  const observe = async (id: string) => {
    const result = await ipc.call(HTTP_MULTI_METHODS.OBSERVE, id);
    if (result === null) return undefined;
    const value = controlObject(result, [
      'channelId',
      'chargedAtomic',
      'refundedAtomic',
      'transaction',
    ]);
    assert.equal(typeof value.channelId, 'string');
    assert.equal(typeof value.chargedAtomic, 'string');
    assert.equal(typeof value.refundedAtomic, 'string');
    assert.equal(typeof value.transaction, 'string');
    return observedSettlement(paths, {
      channelId: String(value.channelId),
      chargedAtomic: String(value.chargedAtomic),
      refundedAtomic: String(value.refundedAtomic),
      transaction: String(value.transaction),
    });
  };
  const backend: SellerSessionBackend = {
    inspect: () => inspectBatchSession(paths),
    renew: (expectedChannelId, terms) =>
      renewBatchSession({
        paths,
        expectedChannelId,
        terms,
        now: Date.now,
        observe,
      }),
    async create(terms) {
      const service = await createBatchSeller({
        terms,
        paths,
        authorizer,
        now: Date.now,
        openingNeverLanded: async () => false,
        observeOpening: async (opening) =>
          (await ipc.call(
            HTTP_MULTI_METHODS.OPENED,
            opening.voucher!.channelId,
          )) === true,
        observe,
        chainStatus: channelReads(() => CHANNEL_OPEN).read,
        facilitator: async () => ({
          closeSettled: async () => undefined,
          verify: async (payment) => {
            const value = controlObject(
              await ipc.call(HTTP_MULTI_METHODS.VERIFY, {
                terms,
                payload: payment.payload,
              }),
              ['isValid', 'payer'],
            );
            assert.equal(typeof value.payer, 'string');
            return {
              isValid: value.isValid === true,
              payer: String(value.payer),
            };
          },
          settle: async (payment) => {
            const value = controlObject(
              await ipc.call(HTTP_MULTI_METHODS.SETTLE, {
                terms,
                payload: payment.payload,
              }),
              ['success', 'transaction', 'network', 'payer'],
            );
            assert.equal(value.network, DEVNET);
            assert.equal(typeof value.transaction, 'string');
            return {
              success: value.success === true,
              transaction: String(value.transaction),
              network: DEVNET,
              payer: terms.buyer,
            };
          },
        }),
      });
      return {
        ...service,
        accept: async (...args) => {
          await service.accept(...args);
          if (ack()) throw new Error('Synthetic acknowledgment unavailable');
        },
      };
    },
  };
  return {
    description: {
      network: DEVNET,
      mint: role.mint,
      payTo: role.payTo!,
      feePayer: role.facilitator!,
      authorizer: role.authorizer!,
      protocolFeeBps: PROTOCOL_FEE.bps,
      treasury: DEVNET_GYBLOS_TREASURY,
    },
    sessions: { registry: singleBuyerRegistry(buyerNodeId, backend) },
    close: async () => {},
  };
}
