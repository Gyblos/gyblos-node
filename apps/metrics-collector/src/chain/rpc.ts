// Owns the Solana JSON-RPC reads the chain index makes, one call per request (a batch is billed and
// rate-limited per call anyway): signatures of an address (finalized, newest first, with each one's
// error, block time and memo), one transaction, and accounts with their owner. The URL must be https
// (http only on loopback) with no credentials or fragment; a query may carry a provider key (the URL is
// never logged). Redirects are refused, answers are size-capped and matched by id. Any HTTP or RPC
// error, or a transaction the RPC cannot return, throws: the run stops and nothing past it is marked as
// read. A refusal of the caller (a rate limit, or a 403 such as the public devnet RPC answers Cloudflare
// Workers) throws an error marked as such, which lets the run move to its fallback endpoint; so does an
// endpoint whose genesis hash is not the indexed network's, marked apart as a wrong network.
import { SOLANA_NETWORKS } from '@gyblos/config/network';

import {
  CHAIN_DEVNET_HOSTS,
  CHAIN_INDEX,
  LOOPBACK_HOSTS,
  type CollectorChain,
} from '../constants';
import {
  boundedNum,
  ChainShapeError,
  list,
  nullable,
  record,
  text,
} from './json';

const FINALIZED = 'finalized';
const JSON_RPC = '2.0';
const HTTPS = 'https:';
const HTTP = 'http:';
// HTTP statuses that refuse this caller rather than the call: the next endpoint may serve it.
const REFUSING_STATUSES: readonly number[] = [403, 429];

// The reason of an endpoint that serves another network than the indexed one.
export const WRONG_NETWORK = 'wrong network';

export class ChainRpcError extends Error {
  constructor(
    readonly reason: string,
    // The endpoint refused this caller (HTTP 403 or 429, or the RPC's own rate-limit code).
    readonly rateLimited = false,
    // The endpoint serves another network (its genesis hash differs): never a rate limit.
    readonly wrongNetwork = false,
  ) {
    super(`solana rpc: ${reason}`);
    this.name = 'ChainRpcError';
  }
}

// The configured RPC URL, or undefined when it is not one the index may call. A known provider's
// mainnet host is moved to its devnet host (CHAIN_DEVNET_HOSTS), keeping path and key.
export function chainRpcUrl(
  value: unknown,
  chain: CollectorChain,
): string | undefined {
  if (typeof value !== 'string') return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  const devnetHost =
    chain.network === SOLANA_NETWORKS.DEVNET &&
    Object.hasOwn(CHAIN_DEVNET_HOSTS, url.hostname)
      ? CHAIN_DEVNET_HOSTS[url.hostname]
      : undefined;
  if (devnetHost) url.hostname = devnetHost;
  const allowed =
    url.protocol === HTTPS ||
    (url.protocol === HTTP && LOOPBACK_HOSTS.has(url.hostname));
  return allowed && !url.username && !url.password && !url.hash
    ? url.toString()
    : undefined;
}

export interface ChainAccount {
  owner: string;
  data: string;
}
// One entry of an address's signature list: enough to count and filter without reading the
// transaction. The memo is the RPC's rendering ("[length] text", several joined by "; ").
export interface ChainSignature {
  signature: string;
  slot: number;
  failed: boolean;
  blockTimeMs: number | null;
  memo: string | null;
}
export interface ChainRpc {
  // Signatures of `address`, newest first: newer than `until`, older than `before`, one page.
  signatures(
    address: string,
    options: { until?: string; before?: string },
  ): Promise<ChainSignature[]>;
  transaction(signature: string, encoding?: 'json'): Promise<unknown>;
  // Each address's owner and base64 data, in the order asked; null when the account does not exist.
  accounts(addresses: string[]): Promise<(ChainAccount | null)[]>;
}

async function readCapped(response: Response): Promise<unknown> {
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > CHAIN_INDEX.maxResponseBytes)
    throw new ChainRpcError('answer too large');
  const body = await response.text();
  if (body.length > CHAIN_INDEX.maxResponseBytes)
    throw new ChainRpcError('answer too large');
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new ChainRpcError('answer not json');
  }
}

// Sends one JSON-RPC call and returns its result.
function caller(url: string, fetcher: typeof fetch) {
  let nextId = 0;
  return async (method: string, params: unknown[]) => {
    const id = ++nextId;
    const response = await fetcher(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: JSON_RPC, id, method, params }),
      // Workers refuses `redirect: 'error'` (a TypeError); `manual` turns a redirect into a 3xx answer,
      // refused below as not ok, so the RPC's answer is never taken from another URL.
      redirect: 'manual',
      signal: AbortSignal.timeout(CHAIN_INDEX.requestTimeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ChainRpcError(
        `HTTP ${response.status}`,
        REFUSING_STATUSES.includes(response.status),
      );
    }
    const reply = record(await readCapped(response), 'rpc reply');
    if (reply.jsonrpc !== JSON_RPC || reply.id !== id)
      throw new ChainShapeError('rpc reply');
    if (reply.error) {
      const code = Number(record(reply.error, 'rpc error').code);
      throw new ChainRpcError(
        `error ${code}`,
        (CHAIN_INDEX.rateLimitCodes as readonly number[]).includes(code),
      );
    }
    return reply.result;
  };
}

function signatureOf(entry: unknown): ChainSignature {
  const value = record(entry, 'signature');
  const blockTime = nullable(value.blockTime, (present) =>
    boundedNum(present, 'signature.blockTime', 0, CHAIN_INDEX.maxBlockTimeSec),
  );
  return {
    signature: text(value.signature, 'signature'),
    slot: boundedNum(value.slot, 'signature.slot', 0, CHAIN_INDEX.maxSlot),
    failed: value.err !== null && value.err !== undefined,
    blockTimeMs:
      blockTime === null ? null : blockTime * CHAIN_INDEX.msPerSecond,
    memo: nullable(value.memo, (present) => text(present, 'signature.memo')),
  };
}

export function createChainRpc(
  url: string,
  fetcher: typeof fetch = fetch,
  // The genesis hash of the network the index reads. When given, the endpoint's own genesis hash is
  // asked once before its first call, and an endpoint of another network (a mainnet URL configured
  // for devnet) is refused, so the run moves to the next endpoint and never stores another network's
  // signatures.
  expectedGenesis?: string,
  verified?: Set<string>,
): ChainRpc {
  const raw = caller(url, fetcher);
  const verifiedKey = `${expectedGenesis ?? ''} ${url}`;
  let checked: Promise<void> | undefined;
  const verify = async () => {
    if (verified?.has(verifiedKey)) return;
    const genesis = await raw('getGenesisHash', []);
    if (genesis !== expectedGenesis)
      throw new ChainRpcError(WRONG_NETWORK, false, true);
    verified?.add(verifiedKey);
  };
  const call = async (method: string, params: unknown[]) => {
    if (expectedGenesis) {
      checked ??= verify().catch((error: unknown) => {
        // A failed check (a timeout, an HTTP error) is asked again on the next call.
        if (!(error instanceof ChainRpcError && error.wrongNetwork))
          checked = undefined;
        throw error;
      });
      await checked;
    }
    return raw(method, params);
  };
  return {
    async signatures(address, { until, before }) {
      const result = await call('getSignaturesForAddress', [
        address,
        {
          limit: CHAIN_INDEX.signaturesPerPage,
          commitment: FINALIZED,
          ...(until ? { until } : {}),
          ...(before ? { before } : {}),
        },
      ]);
      return list(result, 'signatures').map(signatureOf);
    },
    async transaction(signature, encoding) {
      const result = await call('getTransaction', [
        signature,
        {
          encoding: encoding ?? 'jsonParsed',
          maxSupportedTransactionVersion: CHAIN_INDEX.maxTransactionVersion,
          commitment: FINALIZED,
        },
      ]);
      // A listed, finalized transaction the RPC cannot return now (a lagging backend): retry later.
      if (result === null || result === undefined)
        throw new ChainRpcError('transaction unavailable');
      return result;
    },
    async accounts(addresses) {
      if (!addresses.length) return [];
      const result = await call('getMultipleAccounts', [
        addresses,
        { encoding: 'base64', commitment: FINALIZED },
      ]);
      const value = list(record(result, 'accounts').value, 'accounts.value');
      if (value.length !== addresses.length)
        throw new ChainShapeError('accounts.value');
      return value.map((entry) =>
        nullable(entry, (present) => {
          const account = record(present, 'account');
          return {
            owner: text(account.owner, 'account.owner'),
            data: text(list(account.data, 'account.data')[0], 'data'),
          };
        }),
      );
    },
  };
}
