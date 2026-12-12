import { addressLookup } from './address-lookup';
import type { ListedOwner } from './chain-txs-shape';
import { explorerTxUrl, type ExplorerNetwork } from './config';
import { CHAIN_CHANNELS, CHAIN_TXS, DISPLAY } from './constants';
import { short, usdcFixed } from './format';
import {
  integerText,
  list,
  nullable,
  num,
  record,
  SourceShapeError,
  text,
  timestamp,
} from './validate';

export const CHANNEL_STATE_LABELS = {
  open: 'Open',
  closing: 'Closing',
  closed: 'Closed',
} as const;
export type ChannelState = keyof typeof CHANNEL_STATE_LABELS;
export const CHANNEL_CLOSE_LABELS = {
  settle_and_seal: 'Settle',
  seal: 'Withdraw',
} as const;
export type ChannelCloseKind = keyof typeof CHANNEL_CLOSE_LABELS;

export interface BuyerChannel {
  channel: string;
  recipients: string[];
  openedAt: number | null;
  state: ChannelState;
  depositAtomic: bigint;
  spentAtomic: bigint;
  refundAtomic: bigint | null;
  closedAt: number | null;
  closeKind: ChannelCloseKind | null;
  closeSignature: string | null;
}
export interface BuyerChannelPage {
  payer: string;
  total: number;
  page: number;
  channels: BuyerChannel[];
}

function atomic(value: unknown, where: string) {
  const read = BigInt(integerText(value, where));
  if (read < 0n) throw new SourceShapeError(where);
  return read;
}
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const SIGNATURE_BYTES = 64;
const HEX_RADIX = 16;

function address(value: unknown, where: string) {
  const read = addressLookup(text(value, where));
  if (!read) throw new SourceShapeError(where);
  return read;
}
function signature(value: unknown, where: string) {
  const read = text(value, where);
  let number = 0n;
  for (const character of read) {
    const digit = BASE58.indexOf(character);
    if (digit < 0) throw new SourceShapeError(where);
    number = number * BigInt(BASE58.length) + BigInt(digit);
  }
  const zeros = read.length - read.replace(/^1+/, '').length;
  const hex = number ? number.toString(HEX_RADIX) : '';
  if (zeros + Math.ceil(hex.length / 2) !== SIGNATURE_BYTES)
    throw new SourceShapeError(where);
  return read;
}
const when = (value: unknown, where: string) =>
  nullable(value, (present) => timestamp(present, where));

function oneOf<T extends string>(
  value: unknown,
  known: Record<T, string>,
  where: string,
): T {
  const read = text(value, where);
  const found = Object.keys(known).find((key): key is T => key === read);
  if (!found) throw new SourceShapeError(where);
  return found;
}

function buyerChannel(value: unknown): BuyerChannel {
  const source = record(value, 'channel');
  return {
    channel: address(source.channel, 'channel.channel'),
    recipients: list(source.recipients, 'channel.recipients').map((owner) =>
      address(owner, 'channel.recipient'),
    ),
    openedAt: when(source.openedAt, 'channel.openedAt'),
    state: oneOf(source.state, CHANNEL_STATE_LABELS, 'channel.state'),
    depositAtomic: atomic(source.depositAtomic, 'channel.depositAtomic'),
    spentAtomic: atomic(source.spentAtomic, 'channel.spentAtomic'),
    refundAtomic: nullable(source.refundAtomic, (present) =>
      atomic(present, 'channel.refundAtomic'),
    ),
    closedAt: when(source.closedAt, 'channel.closedAt'),
    closeKind: nullable(source.closeKind, (present) =>
      oneOf(present, CHANNEL_CLOSE_LABELS, 'channel.closeKind'),
    ),
    closeSignature: nullable(source.closeSignature, (present) =>
      signature(present, 'channel.closeSignature'),
    ),
  };
}

export function parseChainChannels(value: unknown): BuyerChannelPage {
  const body = record(value, 'channels');
  const total = num(body.total, 'channels.total');
  const page = num(body.page, 'channels.page');
  if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(page))
    throw new SourceShapeError('channels.total');
  return {
    payer: address(body.payer, 'channels.payer'),
    total,
    page,
    channels: list(body.channels, 'channels.channels').map(buyerChannel),
  };
}

export function chainChannelsUrl(
  collector: string,
  payer: string,
  page: number,
) {
  const params = new URLSearchParams({
    [CHAIN_CHANNELS.payerParam]: payer,
    [CHAIN_TXS.limitParam]: String(CHAIN_CHANNELS.pageRows),
  });
  if (page > 1) params.set(CHAIN_TXS.pageParam, String(page));
  return `${collector}${CHAIN_CHANNELS.path}?${params.toString()}`;
}

export function channelRow(
  channel: BuyerChannel,
  owners: ReadonlyMap<string, ListedOwner>,
  network: ExplorerNetwork,
) {
  const payTo = channel.recipients[0] ?? null;
  const signature = channel.closeSignature;
  return {
    key: channel.channel,
    channel: channel.channel,
    payTo,
    seller: payTo ? (owners.get(payTo) ?? null) : null,
    state: channel.state,
    label: CHANNEL_STATE_LABELS[channel.state],
    openedAt: channel.openedAt,
    closedAt: channel.closedAt,
    deposit: usdcFixed(channel.depositAtomic),
    spent: usdcFixed(channel.spentAtomic),
    refund:
      channel.refundAtomic === null ? '—' : usdcFixed(channel.refundAtomic),
    close:
      signature && channel.closeKind
        ? {
            label: CHANNEL_CLOSE_LABELS[channel.closeKind],
            signature: short(
              signature,
              DISPLAY.signatureEdge,
              DISPLAY.signatureEdge,
            ),
            href: explorerTxUrl(signature, network),
          }
        : null,
  };
}
