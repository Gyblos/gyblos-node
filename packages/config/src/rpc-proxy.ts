import { HTTP_STATUS } from './limits';
import { CHANNEL_PROGRAM } from './network';

export const RPC_PROXY_ORIGIN = 'https://rpc.gyblos.com' as const;

export const RPC_PROXY_PATH = '/v1/mainnet' as const;

export const RPC_PROXY_URL = `${RPC_PROXY_ORIGIN}${RPC_PROXY_PATH}` as const;

export const RPC_PROXY_LIMITS = {
  maxBatch: 20,
  maxTransactionBytes: 1232,
  maxBodyBytes: 128 * 1024,
  maxResponseBytes: 1024 * 1024,
  upstreamMs: 8_000,
} as const;

export const RPC_PROXY_CODES = {
  UNAUTHORIZED: 'UNAUTHORIZED',
  METHOD_DENIED: 'METHOD_DENIED',
  INVALID: 'INVALID',
  RATE_LIMITED: 'RATE_LIMITED',
  CAP_REACHED: 'CAP_REACHED',
  UNAVAILABLE: 'UNAVAILABLE',
  UPSTREAM_UNAVAILABLE: 'UPSTREAM_UNAVAILABLE',
  NOT_FOUND: 'NOT_FOUND',
} as const;

export const RPC_PROXY_STATUS = {
  ok: HTTP_STATUS.ok,
  badRequest: HTTP_STATUS.badRequest,
  unauthorized: HTTP_STATUS.unauthorized,
  forbidden: HTTP_STATUS.forbidden,
  notFound: HTTP_STATUS.notFound,
  payloadTooLarge: HTTP_STATUS.payloadTooLarge,
  tooManyRequests: HTTP_STATUS.tooManyRequests,
  badGateway: HTTP_STATUS.badGateway,
  serviceUnavailable: 503,
} as const;

export const RPC_PROXY_SEND = 'sendTransaction' as const;

export const RPC_PROXY_METHODS = [
  'getAccountInfo',
  'getBalance',
  'getBlockTime',
  'getEpochInfo',
  'getFeeForMessage',
  'getFirstAvailableBlock',
  'getGenesisHash',
  'getLatestBlockhash',
  'getMinimumBalanceForRentExemption',
  'getMultipleAccounts',
  'getSignatureStatuses',
  'getSignaturesForAddress',
  'getSlot',
  'getTransaction',
  'isBlockhashValid',
  'minimumLedgerSlot',
  RPC_PROXY_SEND,
  'simulateTransaction',
] as const;

export const RPC_PROXY_PAYMENT_PROGRAMS = {
  paymentChannels: CHANNEL_PROGRAM,
  computeBudget: 'ComputeBudget111111111111111111111111111111',
  memo: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
  associatedToken: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
} as const;
