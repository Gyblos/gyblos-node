import assert from 'node:assert/strict';

import {
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from '@solana/kit';
import { COMPUTE_BUDGET_PROGRAM_ADDRESS } from '@x402/svm';

const SET_COMPUTE_UNIT_PRICE = 3;
const PRICE_BYTES = 9;

export function wirePricing(wire: string | undefined) {
  assert.ok(wire);
  const message = getCompiledTransactionMessageDecoder().decode(
    getTransactionDecoder().decode(Buffer.from(wire, 'base64')).messageBytes,
  );
  if (message.version === 1) return { version: message.version, prices: [] };
  const prices = message.instructions.flatMap((instruction) => {
    const data = instruction.data;
    return message.staticAccounts[instruction.programAddressIndex] ===
      COMPUTE_BUDGET_PROGRAM_ADDRESS &&
      data?.[0] === SET_COMPUTE_UNIT_PRICE &&
      data.length === PRICE_BYTES
      ? [Buffer.from(data).readBigUInt64LE(1)]
      : [];
  });
  return { version: message.version, prices };
}
