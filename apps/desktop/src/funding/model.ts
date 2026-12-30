// Public payment funding facts. Unknown observations are distinct from confirmed zero.
import {
  BATCH_SESSION_DEFAULTS,
  channelDepositInRange,
} from '@gyblos/config/batch-session';
import { DEVNET, MAINNET } from '@gyblos/config/network';
import { MAINNET_PILOT_MAX_USDC_ATOMIC } from '@gyblos/core/constants';
import { channelBlockerMessage } from '@gyblos/node/buyer-channel-message';
import {
  BUYER_POOL_REFUSAL,
  type BuyerPoolRefusal,
} from '@gyblos/node/constants';
import { atomicToUsdc, usdcToAtomic } from '@gyblos/node/node-config-price';
import {
  isPaidChannelBlocker,
  type PaidChannelBlocker,
} from '@gyblos/protocol/buyer-api';
import {
  controlAddress,
  controlAtomic,
  controlInteger,
  controlObject,
} from '@gyblos/protocol/control-validation';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import type { ChannelSettings } from '../channel-settings';
import { MONEY_COPY } from '../money-copy';
import { networkLabel } from '../network-view';
import { OPTIONAL_FUNDING_FIELDS } from './constants';
import { refusedInChat, welcomeCovered } from './exhausted';

export { welcomeCovered } from './exhausted';

export const FUNDING = {
  balance: 'desktop:buyer-funding',
  channelLimit: 'channel-limit',
  copy: 'desktop:copy-funding-address',
  faucet: 'desktop:open-devnet-faucet',
  prepare: 'desktop:prepare-paid-channel',
  circle: 'https://faucet.circle.com/',
} as const;
export interface BuyerFunding {
  welcome?: true;
  network: typeof DEVNET | typeof MAINNET;
  payer: string;
  balanceAtomic: string | null;
  lastBalanceAtomic?: string;
  lastBalanceAt?: number;
  faucetAvailable: boolean;
  channelId?: string;
  channelRemainingAtomic: string | null;
  renewalDepositAtomic?: string;
  poolLimited?: true;
  poolRefusal?: BuyerPoolRefusal;
  poolCommittedAtomic?: string;
  idleAtomic?: string;
  channelBlocker?: PaidChannelBlocker;
  solLamports?: string | null;
}
function fundingBlocker(value: unknown): PaidChannelBlocker | undefined {
  return isPaidChannelBlocker(value) ? value : undefined;
}
export function fundingAmount(atomic: string) {
  return atomicToUsdc(BigInt(atomic)) + ' USDC';
}
export function usdcDigits(atomic: string) {
  const [whole = '0', fraction = ''] = atomicToUsdc(BigInt(atomic)).split('.');
  return whole + '.' + fraction.padEnd(2, '0');
}
export function shortWalletNotice(
  requiredAtomic: string,
  balanceAtomic: string,
  network: string,
) {
  return (
    'Not enough USDC to open a channel: need ' +
    usdcDigits(requiredAtomic) +
    ', you have ' +
    usdcDigits(balanceAtomic) +
    ' (' +
    networkLabel(network).toLowerCase() +
    '). Your draft is kept.'
  );
}
export function shortWalletRefreshed(balanceAtomic: string, network: string) {
  return (
    'Balance refreshed: ' +
    usdcDigits(balanceAtomic) +
    ' USDC (' +
    networkLabel(network).toLowerCase() +
    ') — enough to open a channel. Your draft is kept.'
  );
}
export function channelDepositAtomic(value: string) {
  try {
    return usdcToAtomic(value.trim());
  } catch {
    return null;
  }
}
export const CHANNEL_DEPOSIT_RANGE_ERROR =
  'Enter an amount from ' +
  atomicToUsdc(BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic)) +
  ' to ' +
  atomicToUsdc(BigInt(BATCH_SESSION_DEFAULTS.maxDepositAtomic)) +
  ' USDC.';
export function channelDepositError(value: string) {
  const atomic = channelDepositAtomic(value);
  if (atomic === null) return 'Enter a valid USDC amount.';
  return channelDepositInRange(atomic) ? '' : CHANNEL_DEPOSIT_RANGE_ERROR;
}
export function fundingBlocksSend(
  available: ReturnType<typeof autoFundingAvailable>,
): available is Exclude<ReturnType<typeof autoFundingAvailable>, boolean> {
  return available !== true && available !== false;
}
export function knownShortRenewal(
  observations: readonly (BuyerFunding | null)[],
) {
  return observations.some((item) => !!item?.renewalDepositAtomic);
}
export function addFundsTitle(funding: BuyerFunding | null) {
  return funding
    ? 'Add funds on ' + networkLabel(funding.network)
    : 'Add funds';
}
export function pilotFunding(balanceAtomic: string) {
  const cap = BigInt(MAINNET_PILOT_MAX_USDC_ATOMIC);
  const balance = BigInt(balanceAtomic);
  return {
    missingAtomic: String(balance < cap ? cap - balance : 0n),
    channels: Number(balance / cap),
  };
}
export const channelUnchecked = (funding: BuyerFunding | null) =>
  !funding || funding.channelBlocker === SESSION_CODES.STATUS_UNKNOWN;
export function sellerChannelStatus(funding: BuyerFunding | null) {
  const blocker = funding?.channelBlocker;
  if (blocker === SESSION_CODES.CLOSED)
    return {
      label: 'Settled',
      description:
        'Final settlement is confirmed. Review the previous deposit before authorizing a replacement.',
    };
  if (blocker === SESSION_CODES.EXPIRED)
    return {
      label: 'Expired',
      description:
        'This channel has expired. Review the previous deposit before authorizing a replacement.',
    };
  if (!funding || blocker === SESSION_CODES.STATUS_UNKNOWN)
    return {
      label: MONEY_COPY.channelCheckLabel,
      description: MONEY_COPY.channelCheckDetail,
    };
  if (blocker)
    return {
      label: 'Needs review',
      description: channelBlockerMessage(blocker),
    };
  if (
    funding.channelId &&
    funding.channelRemainingAtomic !== null &&
    (BigInt(funding.channelRemainingAtomic) > 0n || fundedRenewal(funding))
  )
    return {
      label: 'Ready',
      description: 'The buyer will check this channel again when you send.',
    };
  return {
    label: 'No verified channel',
    description: 'Review the seller and deposit terms before sending.',
  };
}
export function renewalShortfall(
  funding: Pick<
    BuyerFunding,
    'balanceAtomic' | 'channelRemainingAtomic' | 'renewalDepositAtomic'
  >,
) {
  if (
    !funding.renewalDepositAtomic ||
    funding.channelRemainingAtomic === null ||
    funding.balanceAtomic === null
  )
    return undefined;
  const funds =
    BigInt(funding.balanceAtomic) + BigInt(funding.channelRemainingAtomic);
  const renewal = BigInt(funding.renewalDepositAtomic);
  return funds >= renewal ? '0' : String(renewal - funds);
}
function fundedRenewal(funding: BuyerFunding) {
  return renewalShortfall(funding) === '0'
    ? funding.renewalDepositAtomic
    : undefined;
}
export function sellerResponseLimit(
  funding: BuyerFunding | null,
  deposit: string,
) {
  return (
    (funding && fundedRenewal(funding)) ??
    funding?.channelRemainingAtomic ??
    deposit
  );
}
export function fundedByIdle(funding: BuyerFunding): BuyerFunding {
  if (funding.idleAtomic === undefined || funding.balanceAtomic === null)
    return funding;
  return {
    ...funding,
    balanceAtomic: String(
      BigInt(funding.balanceAtomic) + BigInt(funding.idleAtomic),
    ),
    poolLimited: undefined,
    poolRefusal: undefined,
    poolCommittedAtomic: undefined,
  };
}
type FundingPolicy = {
  payer: string;
  depositAtomic?: string;
  maxAtomic: string;
  automaticChannels?: boolean;
};
export function channelCovered(
  funding: Pick<
    BuyerFunding,
    'channelBlocker' | 'channelRemainingAtomic' | 'renewalDepositAtomic'
  >,
) {
  return (
    !funding.channelBlocker &&
    !funding.renewalDepositAtomic &&
    funding.channelRemainingAtomic != null &&
    BigInt(funding.channelRemainingAtomic) > 0n
  );
}
export function autoFundingAvailable(
  policy: FundingPolicy,
  observations: readonly (BuyerFunding | null)[],
) {
  const deposit = policy.depositAtomic;
  if (!deposit || !observations.length) return null;
  const capacity = observations.map((item) => {
    if (!item || item.payer !== policy.payer) return null;
    if (welcomeCovered(item)) return true;
    if (item.channelBlocker) return item.channelBlocker;
    const escrow = item.channelRemainingAtomic;
    if (channelCovered(item)) return true;
    if (item.poolLimited) return FUNDING.channelLimit;
    if (
      item.renewalDepositAtomic &&
      BigInt(item.renewalDepositAtomic) >= BigInt(policy.maxAtomic)
    )
      return item.balanceAtomic === null ? null : Boolean(fundedRenewal(item));
    if (escrow != null) return FUNDING.channelLimit;
    if (item.balanceAtomic === null) return null;
    return channelOpensWith(item.balanceAtomic, deposit);
  });
  if (capacity.includes(true)) return true;
  const blocker = capacity.find(isPaidChannelBlocker);
  if (blocker) return blocker;
  if (capacity.includes(null)) return null;
  return capacity.includes(false) ? false : FUNDING.channelLimit;
}
export function pinnedFundingNotice(
  funding: BuyerFunding | null,
  policy: FundingPolicy | null | undefined,
  channels?: ChannelSettings,
) {
  if (
    (funding?.payer === policy?.payer && welcomeCovered(funding)) ||
    (funding &&
      refusedInChat(funding, channels, policy?.automaticChannels !== false))
  )
    return undefined;
  const blocker = funding
    ? funding.channelBlocker
    : SESSION_CODES.STATUS_UNKNOWN;
  if (blocker) return channelBlockerMessage(blocker);
  const available = policy
    ? autoFundingAvailable(policy, [funding && fundedByIdle(funding)])
    : null;
  if (
    available === true ||
    (available === false && !knownShortRenewal([funding]))
  )
    return undefined;
  return autoFundingNotice(available);
}
export function autoFundingNotice(
  available: Exclude<ReturnType<typeof autoFundingAvailable>, true>,
  partial = false,
) {
  if (isPaidChannelBlocker(available))
    return (
      channelBlockerMessage(available) +
      (partial ? ' The catalog is partial. Try again.' : '')
    );
  if (partial)
    return 'The catalog is partial. No seller in these results has verified funding for this response. Try again.';
  if (available === false) return 'Add USDC to open a channel.';
  if (available === FUNDING.channelLimit)
    return 'Channel capacity cannot cover this response. Review Billing.';
  return 'Could not confirm channel funds. Check Billing and try again.';
}
export function depositShortfall(balanceAtomic: string, depositAtomic: string) {
  const difference =
    BigInt(controlAtomic(depositAtomic)) - BigInt(controlAtomic(balanceAtomic));
  return difference > 0n ? String(difference) : '0';
}
export function channelOpensWith(balanceAtomic: string, depositAtomic: string) {
  const balance = BigInt(balanceAtomic);
  return (
    balance >= BigInt(depositAtomic) ||
    balance >= BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic)
  );
}
export function openingShortfall(balanceAtomic: string, depositAtomic: string) {
  const { minDepositAtomic } = BATCH_SESSION_DEFAULTS;
  const smallest =
    BigInt(depositAtomic) < BigInt(minDepositAtomic)
      ? depositAtomic
      : minDepositAtomic;
  return depositShortfall(balanceAtomic, smallest);
}
export function poolRefusalOf(value: unknown): BuyerPoolRefusal | undefined {
  return Object.values(BUYER_POOL_REFUSAL).find((reason) => reason === value);
}
function poolCommittedOf(value: unknown) {
  try {
    return typeof value === 'string' ? controlAtomic(value) : undefined;
  } catch {
    return undefined;
  }
}
export function parseBuyerFunding(value: unknown): BuyerFunding | null {
  try {
    const present = (key: string) =>
      value !== null && typeof value === 'object' && Object.hasOwn(value, key);
    const row = controlObject(value, [
      'network',
      'payer',
      'balanceAtomic',
      'faucetAvailable',
      'channelRemainingAtomic',
      ...OPTIONAL_FUNDING_FIELDS.filter(present),
      ...(present('lastBalanceAtomic')
        ? ['lastBalanceAtomic', 'lastBalanceAt']
        : []),
    ]);
    if (
      (row.renewalDepositAtomic !== undefined &&
        (row.channelId === undefined ||
          row.channelRemainingAtomic === null ||
          row.channelBlocker !== undefined ||
          row.renewalDepositAtomic === '0' ||
          row.poolLimited)) ||
      (row.channelBlocker !== undefined &&
        !fundingBlocker(row.channelBlocker)) ||
      (row.poolLimited !== undefined && row.poolLimited !== true) ||
      (row.network !== DEVNET && row.network !== MAINNET) ||
      row.faucetAvailable !==
        (row.network === DEVNET && row.balanceAtomic !== null)
    )
      return null;
    return {
      network: row.network,
      ...(row.renewalDepositAtomic !== undefined && {
        renewalDepositAtomic: controlAtomic(row.renewalDepositAtomic),
      }),
      ...(row.channelId !== undefined && {
        channelId: controlAddress(row.channelId),
      }),
      ...(row.lastBalanceAtomic !== undefined && {
        lastBalanceAtomic: controlAtomic(row.lastBalanceAtomic),
        lastBalanceAt: controlInteger(row.lastBalanceAt, 1),
      }),
      ...(fundingBlocker(row.channelBlocker) && {
        channelBlocker: fundingBlocker(row.channelBlocker),
      }),
      ...(row.poolLimited === true && {
        poolLimited: true,
        ...(poolRefusalOf(row.poolRefusal) && {
          poolRefusal: poolRefusalOf(row.poolRefusal),
        }),
        ...(poolCommittedOf(row.poolCommittedAtomic) && {
          poolCommittedAtomic: poolCommittedOf(row.poolCommittedAtomic),
        }),
      }),
      ...(row.idleAtomic !== undefined && {
        idleAtomic: controlAtomic(row.idleAtomic),
      }),
      ...(row.solLamports !== undefined && {
        solLamports:
          row.solLamports === null ? null : controlAtomic(row.solLamports),
      }),
      ...(row.welcome === true &&
        row.network === MAINNET && { welcome: true as const }),
      faucetAvailable: row.faucetAvailable,
      payer: controlAddress(row.payer),
      balanceAtomic:
        row.balanceAtomic === null ? null : controlAtomic(row.balanceAtomic),
      channelRemainingAtomic:
        row.channelRemainingAtomic === null
          ? null
          : controlAtomic(row.channelRemainingAtomic),
    };
  } catch {
    return null;
  }
}
declare global {
  interface Window {
    desktopFunding?: {
      balance(offerId?: string): Promise<BuyerFunding | null>;
      copyAddress(expectedPayer: string): Promise<boolean>;
      openFaucet(expectedPayer: string): Promise<boolean>;
      prepareChannel(offerId: string): Promise<boolean>;
    };
  }
}
