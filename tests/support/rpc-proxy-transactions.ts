import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Instruction,
} from '@solana/kit';
import { buildDepositPayload } from '@x402/svm/batch-settlement/client';

import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config';

const BLOCKHASH = {
  blockhash: blockhash('11111111111111111111111111111111'),
  lastValidBlockHeight: 1n,
};
export const PROGRAMS = {
  paymentChannels: 'CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX',
  associatedToken: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  system: '11111111111111111111111111111111',
  token: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
} as const;

export async function depositWire(): Promise<string> {
  const [payer, feePayer, authorizer, mint, payTo] = await Promise.all([
    generateKeyPairSigner(),
    generateKeyPairSigner(),
    generateKeyPairSigner(),
    generateKeyPairSigner(),
    generateKeyPairSigner(),
  ]);
  const built = await buildDepositPayload({
    blockhash: BLOCKHASH,
    depositAmount: 10_000n,
    feePayer: feePayer.address,
    firstCharge: 0n,
    allowZeroFirstCharge: true,
    mint: mint.address,
    openSlot: 1n,
    payer,
    receiver: payTo.address,
    receiverAuthorizer: authorizer.address,
    salt: 7n,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
    withdrawDelay: 900,
    memo: 'gyblos',
  } as unknown as Parameters<typeof buildDepositPayload>[0]);
  return built.payload.deposit.transaction;
}

export async function wireCalling(programs: readonly string[]) {
  const payer = await generateKeyPairSigner();
  const instructions: Instruction[] = programs.map((program) => ({
    programAddress: address(program),
    accounts: [{ address: payer.address, role: AccountRole.WRITABLE_SIGNER }],
    data: Uint8Array.of(1),
  }));
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (draft) => setTransactionMessageFeePayer(payer.address, draft),
    (draft) => setTransactionMessageLifetimeUsingBlockhash(BLOCKHASH, draft),
    (draft) => appendTransactionMessageInstructions(instructions, draft),
  );
  return getBase64EncodedWireTransaction(compileTransaction(message));
}

export function send(wire: unknown, options: unknown = { encoding: 'base64' }) {
  return {
    jsonrpc: '2.0',
    id: 9,
    method: 'sendTransaction',
    params: [wire, options],
  };
}
