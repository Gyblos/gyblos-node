import {
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getTransactionDecoder,
  getTransactionEncoder,
} from '@solana/kit';

import {
  RPC_PROXY_LIMITS as LIMIT,
  RPC_PROXY_PAYMENT_PROGRAMS as PROGRAM,
  RPC_PROXY_METHODS,
} from '@gyblos/config/rpc-proxy';

const ALLOWED = new Set<string>(Object.values(PROGRAM));
const METHODS = new Set<string>(RPC_PROXY_METHODS);
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/u;
const SEND_TRANSACTION = 'sendTransaction';

function wireBytes(params: unknown): Uint8Array | undefined {
  if (!Array.isArray(params) || params.length !== 2) return undefined;
  const [wire, options]: unknown[] = params;
  if (
    typeof wire !== 'string' ||
    !BASE64.test(wire) ||
    typeof options !== 'object' ||
    options === null ||
    Reflect.get(options, 'encoding') !== 'base64'
  )
    return undefined;
  const bytes = Uint8Array.from(atob(wire), (character) =>
    character.charCodeAt(0),
  );
  return bytes.length <= LIMIT.maxTransactionBytes &&
    btoa(String.fromCharCode(...bytes)) === wire
    ? bytes
    : undefined;
}

function same(left: ArrayLike<number>, right: ArrayLike<number>) {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1)
    if (left[index] !== right[index]) return false;
  return true;
}

function isPaymentTransaction(bytes: Uint8Array): boolean {
  const transaction = getTransactionDecoder().decode(bytes);
  if (!same(getTransactionEncoder().encode(transaction), bytes)) return false;
  const message = getCompiledTransactionMessageDecoder().decode(
    transaction.messageBytes,
  );
  if (
    !same(
      getCompiledTransactionMessageEncoder().encode(message),
      transaction.messageBytes,
    )
  )
    return false;
  if (message.version === 1) return false;
  let payment = false;
  for (const instruction of message.instructions) {
    const program = message.staticAccounts[instruction.programAddressIndex];
    if (program === undefined || !ALLOWED.has(program)) return false;
    if (program === PROGRAM.paymentChannels) payment = true;
  }
  return payment;
}

export function allowedCall(method: string, params: unknown): boolean {
  if (!METHODS.has(method)) return false;
  if (method !== SEND_TRANSACTION) return true;
  try {
    const bytes = wireBytes(params);
    return bytes !== undefined && isPaymentTransaction(bytes);
  } catch {
    return false;
  }
}
