import {
  findAssociatedTokenPda,
  TOKEN_PROGRAM_ADDRESS,
} from '@solana-program/token';
import { address, getBase58Decoder, isAddress, isSignature } from '@solana/kit';

import {
  FINALIZED_COMMITMENT,
  MAINNET_GENESIS,
  MAINNET_USDC,
} from '@gyblos/config/network';

import {
  CREDITS,
  ERRORS,
  JSON_TYPE,
  LIMITS,
  SOLANA_CHECK,
  STATUS,
} from '../constants';
import { limitedText, parseJson, record } from '../contract';
import { reject } from './http';
import { creditOrder, type Order } from './ledger';
import type { GatewayEnv, GatewayPorts } from './types';
import { matchesTransfer } from './usdc-transfer';

export function nativeEnabled(bindings: GatewayEnv) {
  const { USDC_RECIPIENT: recipient, SOLANA_RPC_URL: rpc } = bindings;
  if (!recipient || !isAddress(recipient) || !rpc || !URL.canParse(rpc))
    return false;
  const url = new URL(rpc);
  return (
    url.protocol === 'https:' && !url.username && !url.password && !url.hash
  );
}
export function referenceKey() {
  return getBase58Decoder().decode(
    crypto.getRandomValues(new Uint8Array(CREDITS.referenceBytes)),
  );
}
export function paymentLink(order: Order) {
  if (!order.recipient || !order.reference) return reject();
  const params = new URLSearchParams({
    amount: (order.cents / CREDITS.centsPerDollar).toFixed(2),
    'spl-token': MAINNET_USDC,
    reference: order.reference,
    label: 'Gyblos',
  });
  return { solanaUrl: 'solana:' + order.recipient + '?' + params.toString() };
}
type Rpc =
  | typeof SOLANA_CHECK.GENESIS
  | typeof SOLANA_CHECK.SIGNATURES
  | typeof SOLANA_CHECK.TX;
function rpcCall(url: string, ports: GatewayPorts) {
  const signal = AbortSignal.timeout(LIMITS.metadataTimeout);
  return async (method: Rpc, params: unknown[]) => {
    const id = crypto.randomUUID();
    const response = await ports.upstream(
      new Request(url, {
        method: 'POST',
        headers: { 'content-type': JSON_TYPE },
        redirect: 'error',
        signal,
        body: JSON.stringify({
          jsonrpc: SOLANA_CHECK.VERSION,
          id,
          method,
          params,
        }),
      }),
    );
    if (response.status === STATUS.BUSY) {
      await response.body?.cancel().catch(() => {});
      return reject(ERRORS.PROVIDER_RATE, STATUS.BUSY);
    }
    const value = parseJson(await limitedText(response, LIMITS.fragment));
    if (
      !response.ok ||
      !record(value) ||
      value.id !== id ||
      value.jsonrpc !== SOLANA_CHECK.VERSION ||
      value.error
    )
      return reject(ERRORS.PROVIDER, STATUS.PROVIDER);
    return value.result;
  };
}
export async function checkUsdc(
  order: Order,
  bindings: GatewayEnv,
  ports: GatewayPorts,
) {
  if (
    !nativeEnabled(bindings) ||
    !bindings.SOLANA_RPC_URL ||
    !order.reference ||
    !order.recipient ||
    order.recipient !== bindings.USDC_RECIPIENT
  )
    return false;
  const call = rpcCall(bindings.SOLANA_RPC_URL, ports);
  if ((await call(SOLANA_CHECK.GENESIS, [])) !== MAINNET_GENESIS)
    return reject(ERRORS.CONFIG, STATUS.DOWN);
  const signatures = await call(SOLANA_CHECK.SIGNATURES, [
    order.reference,
    { commitment: FINALIZED_COMMITMENT, limit: CREDITS.signatures },
  ]);
  if (!Array.isArray(signatures)) return false;
  const [ata] = await findAssociatedTokenPda({
    owner: address(order.recipient),
    mint: address(MAINNET_USDC),
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  const candidates: unknown[] = signatures.slice(0, CREDITS.signatures);
  for (const item of candidates) {
    if (
      !record(item) ||
      item.err !== null ||
      item.confirmationStatus !== FINALIZED_COMMITMENT ||
      typeof item.slot !== 'number' ||
      typeof item.signature !== 'string' ||
      !isSignature(item.signature)
    )
      continue;
    const value = await call(SOLANA_CHECK.TX, [
      item.signature,
      {
        commitment: FINALIZED_COMMITMENT,
        encoding: 'json',
        maxSupportedTransactionVersion: 0,
      },
    ]);
    if (matchesTransfer(value, order, ata, item.signature, item.slot))
      return creditOrder(bindings.DB, order, item.signature);
  }
  return false;
}
