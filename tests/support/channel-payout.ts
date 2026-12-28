import {
  AccountRole,
  address,
  getBase58Encoder,
  getU16Encoder,
  type Instruction,
} from '@solana/kit';
import { encodeVoucherMessageBytes } from '@x402/svm';
import { UPTO_PROGRAM } from 'x402-upto-metered';

import type { SessionVoucher } from '@gyblos/protocol/payment-session';

const ED25519_PROGRAM = address('Ed25519SigVerify111111111111111111111111111');
const INSTRUCTIONS_SYSVAR = address(
  'Sysvar1nstructions1111111111111111111111111',
);
const SETTLE = 2;
const HEADER_BYTES = 16;
const KEY_BYTES = 32;
const SIGNATURE_BYTES = 64;
const THIS_INSTRUCTION = 0xffff;

export function settleInstructions(
  buyer: string,
  voucher: SessionVoucher,
): Instruction[] {
  const message = encodeVoucherMessageBytes({
    channelId: voucher.channelId,
    cumulativeAmount: BigInt(voucher.maxClaimableAmount),
    expiresAt: BigInt(voucher.expiresAt),
  });
  const signatureAt = HEADER_BYTES + KEY_BYTES;
  const header = [
    signatureAt,
    THIS_INSTRUCTION,
    HEADER_BYTES,
    THIS_INSTRUCTION,
    signatureAt + SIGNATURE_BYTES,
    message.byteLength,
    THIS_INSTRUCTION,
  ].flatMap((value) => [...getU16Encoder().encode(value)]);
  return [
    {
      programAddress: ED25519_PROGRAM,
      data: Uint8Array.from([
        1,
        0,
        ...header,
        ...getBase58Encoder().encode(buyer),
        ...getBase58Encoder().encode(voucher.signature),
        ...message,
      ]),
    },
    {
      programAddress: address(UPTO_PROGRAM.id),
      accounts: [
        { address: address(voucher.channelId), role: AccountRole.WRITABLE },
        { address: INSTRUCTIONS_SYSVAR, role: AccountRole.READONLY },
      ],
      data: Uint8Array.of(SETTLE),
    },
  ];
}
