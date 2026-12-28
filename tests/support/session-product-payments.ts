// Real private batch journals and SDK vouchers over a synthetic ledger; no RPC or real transaction sends.
import assert from 'node:assert/strict';

import { signBatchVoucher } from '@x402/svm/batch-settlement/client';

import type { ObserveChannel } from '@gyblos/buyer/channel-observer';
import {
  batchPoolPathsIn,
  batchSessionPathsIn,
  DEVNET,
  DEVNET_GYBLOS_TREASURY,
  PROTOCOL_FEE,
} from '@gyblos/config';
import type { SellerPayments } from '@gyblos/node/chain-payments';
import { roleSigner } from '@gyblos/node/roles';
import type {
  BuyerSessionBackend,
  SellerSessionBackend,
} from '@gyblos/node/session-backend';
import * as sessions from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
  type PaymentSessionTerms,
  type SessionSettlement,
} from '@gyblos/protocol/payment-session';

import {
  CHANNEL_DISTRIBUTED,
  CHANNEL_OPEN,
  channelReads,
} from './channel-status';
import type { paidAcceptanceRoles } from './paid-acceptance-config';
import { observedSettlement } from './settlement-observation';
import { singleBuyerRegistry } from './single-buyer-registry';

export async function sessionProductPayments(
  roles: Awaited<ReturnType<typeof paidAcceptanceRoles>>,
  beforeDeposit?: () => Promise<void>,
) {
  assert.equal(roles.seller.role, P2P_ROLES.SELLER);
  const payer = await roleSigner(P2P_ROLES.BUYER, P2P_ROLES.BUYER);
  const authorizer = await roleSigner(P2P_ROLES.SELLER, 'authorizer');
  const calls: string[] = [];
  const opened = new Set<string>();
  const settled = new Map<string, SessionSettlement>();
  let offset = 0;
  let buyerCreates = 0;
  let sellerCreates = 0;
  let lostAcknowledgment = false;
  let acknowledgmentSkips = 0;
  let approvals = 0;
  let walletBalance: string | null = '1000000';
  let refuseClose: boolean | (() => Promise<void>) = false;
  const acknowledged = () => {
    approvals++;
    if (acknowledgmentSkips) {
      acknowledgmentSkips--;
      return;
    }
    if (lostAcknowledgment) {
      lostAcknowledgment = false;
      throw new Error('Synthetic acknowledgment lost');
    }
  };
  const now = () => Date.now() + offset;
  const paths = (role: typeof P2P_ROLES.BUYER | typeof P2P_ROLES.SELLER) =>
    batchSessionPathsIn(process.env, role);
  const inspect = (role: typeof P2P_ROLES.BUYER | typeof P2P_ROLES.SELLER) =>
    'inspectBatchSession' in sessions
      ? sessions.inspectBatchSession(paths(role))
      : Promise.resolve(undefined);
  const observe = async (id: string) =>
    observedSettlement(paths(P2P_ROLES.SELLER), settled.get(id));
  const buyerAt = (
    child: ReturnType<typeof batchSessionPathsIn>,
  ): BuyerSessionBackend => ({
    inspect: () => sessions.inspectBatchSession(child),
    availableBalance: async () => walletBalance,
    observe: (id) => observedSettlement(child, settled.get(id)),
    renew: (expectedChannelId, terms, switchSeller, retire, pooled) =>
      switchSeller
        ? Promise.reject(new PaymentSessionError(SESSION_CODES.BINDING))
        : sessions.renewBatchSession({
            paths: child,
            expectedChannelId,
            terms,
            retire,
            pooled,
            now,
            observe: (id) => observedSettlement(child, settled.get(id)),
          }),
    create: async (terms) => {
      buyerCreates++;
      return sessions.createBatchBuyer({
        terms,
        paths: child,
        payer,
        now,
        hints: async () => ({
          blockhash: '11111111111111111111111111111111',
          lastValidBlockHeight: '1000',
          slot: '1',
        }),
      });
    },
  });
  const seller: SellerSessionBackend = {
    inspect: () => inspect(P2P_ROLES.SELLER),
    renew: (expectedChannelId, terms) =>
      sessions.renewBatchSession({
        paths: paths(P2P_ROLES.SELLER),
        expectedChannelId,
        terms,
        now,
        observe,
      }),
    async create(terms: PaymentSessionTerms) {
      sellerCreates++;
      const financial = await sessions.createBatchSeller({
        terms,
        authorizer,
        paths: paths(P2P_ROLES.SELLER),
        now,
        pollMs: 20,
        observe,
        openingNeverLanded: async () => false,
        observeOpening: async (opening) =>
          opened.has(opening.voucher!.channelId),
        chainStatus: channelReads((id) =>
          settled.has(id) ? CHANNEL_DISTRIBUTED : CHANNEL_OPEN,
        ).read,
        facilitator: async () => ({
          closeSettled: async () => undefined,
          async verify(payment) {
            const raw = payment.payload.voucher;
            assert.ok(raw && typeof raw === 'object');
            const voucher = raw as {
              channelId: string;
              maxClaimableAmount: string;
              expiresAt: number;
              signature: string;
            };
            const expected = await signBatchVoucher(payer, {
              channelId: voucher.channelId,
              maxClaimableAmount: BigInt(voucher.maxClaimableAmount),
              expiresAt: voucher.expiresAt,
            });
            return {
              isValid: voucher.signature === expected.signature,
              payer: terms.buyer,
            };
          },
          async settle(payment) {
            if (refuseClose && payment.payload.type !== 'deposit') {
              if (typeof refuseClose === 'function') await refuseClose();
              throw new Error('Synthetic close refused');
            }
            calls.push(String(payment.payload.type));
            const raw = payment.payload.voucher as {
              channelId: string;
              maxClaimableAmount: string;
            };
            if (payment.payload.type === 'deposit') {
              await beforeDeposit?.();
              opened.add(raw.channelId);
            } else
              settled.set(raw.channelId, {
                channelId: raw.channelId,
                chargedAtomic: raw.maxClaimableAmount,
                refundedAtomic: String(
                  BigInt(terms.depositAtomic) - BigInt(raw.maxClaimableAmount),
                ),
                transaction: 'syntheticConfirmedClose',
              });
            return {
              success: true,
              transaction:
                payment.payload.type === 'deposit'
                  ? 'synthetic-open'
                  : 'syntheticConfirmedClose',
              network: DEVNET,
              payer: terms.buyer,
            };
          },
        }),
      });
      return {
        ...financial,
        async accept(...args) {
          await financial.accept(...args);
          acknowledged();
        },
        async acceptBlock(...args: Parameters<typeof financial.acceptBlock>) {
          await financial.acceptBlock(...args);
          acknowledged();
        },
      };
    },
  };
  const registry = singleBuyerRegistry(roles.buyer.nodeId, seller);
  const observeChannel: ObserveChannel = async (_paths, _terms, id) => {
    if (settled.has(id)) return SESSION_STATES.CLOSED;
    assert.ok(opened.has(id));
    return SESSION_STATES.OPEN;
  };
  return {
    registry,
    observeSettlement: async (id: string) => settled.get(id),
    walletBalance(value: string | null) {
      walletBalance = value;
    },
    observeChannel,
    buyer: async () => buyerAt(paths(P2P_ROLES.BUYER)),
    pool: async (_role: unknown, totalDepositAtomic: string | undefined) =>
      sessions.openBatchBuyerPool({
        paths: batchPoolPathsIn(process.env),
        ...(totalDepositAtomic !== undefined && { totalDepositAtomic }),
        now,
        backend: async (child) => buyerAt(child),
      }),
    seller: async (): Promise<SellerPayments> => ({
      description: {
        network: DEVNET,
        mint: roles.seller.mint,
        payTo: roles.seller.payTo!,
        feePayer: roles.seller.facilitator!,
        authorizer: roles.seller.authorizer!,
        protocolFeeBps: PROTOCOL_FEE.bps,
        treasury: DEVNET_GYBLOS_TREASURY,
      },
      sessions: { registry },
      close: async () => {},
    }),
    calls,
    refuseClose(value: boolean | (() => Promise<void>)) {
      refuseClose = value;
    },
    settled,
    approvals: () => approvals,
    loseAcknowledgment: (skip = 0) => {
      lostAcknowledgment = true;
      acknowledgmentSkips = skip;
    },
    buyerCreates: () => buyerCreates,
    sellerCreates: () => sellerCreates,
    advance: (ms: number) => {
      offset += ms;
    },
  };
}
