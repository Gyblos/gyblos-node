// Only the current main frame may inspect its buyer's public funding state or open the fixed faucet.
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import {
  DEVNET,
  MAINNET,
  SOLANA_NETWORKS,
  usdcNetwork,
} from '@gyblos/config/network';
import type {
  BuyerApiPolicy,
  BuyerSellerChoice,
  PaidChannelEligibility,
} from '@gyblos/protocol/buyer-api';
import { controlHex } from '@gyblos/protocol/control-validation';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import type { FrameSender } from '../window-owner';
import {
  FUNDING_BALANCE_DIAGNOSTICS,
  type FundingBalanceCode,
} from './constants';
import { FUNDING, type BuyerFunding } from './model';

const CODES = FUNDING_BALANCE_DIAGNOSTICS.codes;

interface FundingPorts {
  welcome?(policy: BuyerApiPolicy): Promise<boolean>;
  accepts(event: FrameSender): boolean;
  policy(): BuyerApiPolicy | null;
  rpcUrl(policy: BuyerApiPolicy): Promise<string | null>;
  balance(payer: string, url: string, mint: string): Promise<string | null>;
  lamports?(payer: string, url: string, mint: string): Promise<string | null>;
  resolveOffer(id: string): Promise<BuyerSellerChoice | undefined>;
  fundable(payer: string): Promise<boolean>;
  switching?(
    policy: BuyerApiPolicy,
    seller: BuyerSellerChoice,
    balanceAtomic: string | null,
  ): Promise<Pick<
    BuyerFunding,
    'poolLimited' | 'poolRefusal' | 'poolCommittedAtomic' | 'idleAtomic'
  > | null>;
  remaining(
    policy: BuyerApiPolicy,
    seller: BuyerSellerChoice,
    rpcUrl: string,
  ): Promise<PaidChannelEligibility>;
  copy(text: string): void;
  open(url: string): Promise<void>;
  prepare?(seller: BuyerSellerChoice): Promise<boolean>;
  observed?(code: FundingBalanceCode | undefined, listed: boolean): void;
}
function observe(
  ports: FundingPorts,
  event: FrameSender,
  code: FundingBalanceCode | undefined,
  listed: boolean,
) {
  if (ports.accepts(event))
    ports.observed?.(ports.policy() ? code : CODES.BUYER_UNAVAILABLE, listed);
}
function coalesceBalance(read: FundingPorts['balance']) {
  let observation:
    | {
        payer: string;
        url: string;
        mint: string;
        result: Promise<string | null>;
      }
    | undefined;
  return (payer: string, url: string, mint: string) => {
    if (
      observation?.payer === payer &&
      observation.url === url &&
      observation.mint === mint
    )
      return observation.result;
    const result = read(payer, url, mint).finally(() => {
      if (observation?.result === result) observation = undefined;
    });
    observation = { payer, url, mint, result };
    return result;
  };
}
async function fundingSource(ports: FundingPorts, event: FrameSender) {
  if (!ports.accepts(event)) return null;
  const policy = ports.policy();
  const network = policy && usdcNetwork(policy);
  if (!policy || !network) return null;
  const url = await ports.rpcUrl(policy);
  const current = () => {
    const latest = ports.policy();
    return (
      ports.accepts(event) &&
      latest?.policyId === policy.policyId &&
      latest.payer === policy.payer &&
      latest.network === policy.network &&
      latest.mint === policy.mint
    );
  };
  return url && current() ? { policy, network, url, current } : null;
}
async function fundingAction(
  ports: FundingPorts,
  sharedBalance: FundingPorts['balance'],
  event: FrameSender,
  args: readonly unknown[],
  kind: typeof FUNDING.copy | typeof FUNDING.faucet,
) {
  if (args.length !== 1 || typeof args[0] !== 'string') return false;
  try {
    const target = await fundingSource(ports, event);
    if (
      !target ||
      target.policy.payer !== args[0] ||
      !(await ports.fundable(target.policy.payer)) ||
      !target.current()
    )
      return false;
    if (kind === FUNDING.copy) ports.copy(target.policy.payer);
    else {
      if (
        target.network !== SOLANA_NETWORKS.DEVNET ||
        (await sharedBalance(
          target.policy.payer,
          target.url,
          target.policy.mint,
        )) === null ||
        !target.current()
      )
        return false;
      await ports.open(FUNDING.circle);
    }
    return true;
  } catch {
    return false;
  }
}

function prepareHandler(ports: FundingPorts) {
  return async (
    event: FrameSender,
    args: readonly unknown[],
  ): Promise<boolean> => {
    if (args.length !== 1 || !ports.prepare) return false;
    try {
      const target = await fundingSource(ports, event);
      const seller = target && (await ports.resolveOffer(controlHex(args[0])));
      if (!target || !seller || !target.current()) return false;
      return await ports.prepare(seller);
    } catch {
      return false;
    }
  };
}

async function welcomeListing(
  ports: FundingPorts,
  policy: BuyerApiPolicy,
  seller?: BuyerSellerChoice,
) {
  return (
    seller &&
    policy.network === MAINNET &&
    WELCOME_NODES.some(
      (row) => row.id === seller.modelId && row.node === seller.nodeId,
    ) &&
    (await ports.welcome?.(policy))
  );
}
export function fundingHandlers(ports: FundingPorts) {
  const sharedBalance = coalesceBalance(ports.balance);
  let last:
    { payer: string; url: string; atomic: string; at: number } | undefined;
  return {
    prepare: prepareHandler(ports),
    async balance(
      event: FrameSender,
      args: readonly unknown[],
    ): Promise<BuyerFunding | null> {
      if (args.length > 1) return null;
      let code: FundingBalanceCode | undefined = CODES.SOURCE_UNAVAILABLE;
      try {
        const target = await fundingSource(ports, event);
        if (!target) return null;
        code = CODES.SELLER_UNRESOLVED;
        const seller = await selected(ports, args);
        if (args.length && !seller) return null;
        code = CODES.CHANNEL_UNAVAILABLE;
        const welcome = await welcomeListing(ports, target.policy, seller);
        const [[balanceAtomic, solLamports], channel] = await Promise.all([
          walletReads(ports, sharedBalance, target.policy, target.url),
          seller ? ports.remaining(target.policy, seller, target.url) : null,
        ]);
        const switching =
          seller &&
          channel &&
          (channel.blocker === null ||
            channel.blocker === SESSION_CODES.REPLACEMENT_REQUIRED) &&
          channel.channelRemainingAtomic === null
            ? await ports.switching?.(target.policy, seller, balanceAtomic)
            : null;
        code = CODES.BUYER_CHANGED;
        if (!target.current()) return null;
        code = unreadFigure(ports, balanceAtomic, solLamports);
        if (balanceAtomic !== null)
          last = {
            payer: target.policy.payer,
            url: target.url,
            atomic: balanceAtomic,
            at: Date.now(),
          };
        return {
          ...(balanceAtomic === null &&
            last?.payer === target.policy.payer &&
            last.url === target.url && {
              lastBalanceAtomic: last.atomic,
              lastBalanceAt: last.at,
            }),
          payer: target.policy.payer,
          network:
            target.network === SOLANA_NETWORKS.MAINNET ? MAINNET : DEVNET,
          balanceAtomic,
          faucetAvailable:
            target.network === SOLANA_NETWORKS.DEVNET && balanceAtomic !== null,
          ...(ports.lamports && { solLamports }),
          channelRemainingAtomic: channel?.channelRemainingAtomic ?? null,
          ...(channel?.renewalDepositAtomic && {
            renewalDepositAtomic: channel.renewalDepositAtomic,
          }),
          ...(channel?.channelId && { channelId: channel.channelId }),
          ...(channel?.blocker && { channelBlocker: channel.blocker }),
          ...(welcome && { welcome: true as const }),
          ...switching,
        };
      } catch {
        return null;
      } finally {
        observe(ports, event, code, args.length > 0);
      }
    },
    copy: (event: FrameSender, args: readonly unknown[]) =>
      fundingAction(ports, sharedBalance, event, args, FUNDING.copy),
    faucet: (event: FrameSender, args: readonly unknown[]) =>
      fundingAction(ports, sharedBalance, event, args, FUNDING.faucet),
  };
}

async function walletReads(
  ports: FundingPorts,
  sharedBalance: FundingPorts['balance'],
  { payer, mint }: BuyerApiPolicy,
  url: string,
) {
  const [usdc, sol = null] = await Promise.all([
    sharedBalance(payer, url, mint).catch(() => null),
    ports.lamports?.(payer, url, mint).catch(() => null),
  ]);
  return [usdc, sol] as const;
}
function unreadFigure(
  ports: FundingPorts,
  usdc: string | null,
  sol: string | null,
) {
  if (usdc === null) return CODES.USDC_UNAVAILABLE;
  return ports.lamports && sol === null ? CODES.SOL_UNAVAILABLE : undefined;
}
async function selected(ports: FundingPorts, args: readonly unknown[]) {
  return args.length ? ports.resolveOffer(controlHex(args[0])) : undefined;
}
