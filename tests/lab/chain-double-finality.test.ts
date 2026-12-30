import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getTransferSolInstruction } from '@solana-program/system';
import {
  appendTransactionMessageInstruction,
  createSolanaRpc,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from '@solana/kit';

import { cliE2eChain } from '../support/cli-e2e-chain';

const FUNDS = 1_000_000_000n;

type Chain = Awaited<ReturnType<typeof cliE2eChain>>;
type Rpc = ReturnType<typeof createSolanaRpc>;

async function transfer(
  chain: Chain,
  rpc: Rpc,
  payer: Awaited<ReturnType<typeof generateKeyPairSigner>>,
  amount: bigint,
) {
  const { value: blockhash } = await rpc.getLatestBlockhash().send();
  const signed = await signTransactionMessageWithSigners(
    pipe(
      createTransactionMessage({ version: 0 }),
      (draft) => setTransactionMessageFeePayerSigner(payer, draft),
      (draft) => setTransactionMessageLifetimeUsingBlockhash(blockhash, draft),
      (draft) =>
        appendTransactionMessageInstruction(
          getTransferSolInstruction({
            source: payer,
            destination: chain.vm.feePayer.address,
            amount: lamports(amount),
          }),
          draft,
        ),
    ),
  );
  return {
    wire: getBase64EncodedWireTransaction(signed),
    signature: getSignatureFromTransaction(signed),
  };
}

void test('a failed transaction is not final before the one that landed earlier', async (t) => {
  const chain = await cliE2eChain();
  t.after(chain.close);
  const rpc = createSolanaRpc(chain.url);
  const payer = await generateKeyPairSigner();
  await chain.fund(payer.address, FUNDS, 0n);
  const funded = await rpc.getSignaturesForAddress(payer.address).send();
  chain.finalAfter(60_000);
  const send = async (amount: bigint) => {
    const { wire, signature } = await transfer(chain, rpc, payer, amount);
    await rpc
      .sendTransaction(wire, { encoding: 'base64', skipPreflight: true })
      .send()
      .catch(() => undefined);
    return signature;
  };
  const landed = await send(FUNDS / 2n);
  const failed = await send(FUNDS);
  const listed = async (commitment: 'confirmed' | 'finalized') =>
    (
      await rpc.getSignaturesForAddress(payer.address, { commitment }).send()
    ).map((entry) => entry.signature);
  const before = funded.map((entry) => entry.signature);
  assert.deepEqual(await listed('confirmed'), [failed, landed, ...before]);
  assert.deepEqual(await listed('finalized'), before);
});

void test('the same bytes sent again without preflight answer with their signature, as a real node does', async (t) => {
  const chain = await cliE2eChain();
  t.after(chain.close);
  const rpc = createSolanaRpc(chain.url);
  const payer = await generateKeyPairSigner();
  await chain.fund(payer.address, FUNDS, 0n);
  const { wire, signature } = await transfer(chain, rpc, payer, FUNDS / 2n);
  const send = (skipPreflight: boolean) =>
    rpc.sendTransaction(wire, { encoding: 'base64', skipPreflight }).send();
  assert.equal(await send(true), signature);
  assert.equal(await send(true), signature);
  assert.deepEqual(chain.sent(), [signature]);
  assert.deepEqual(chain.errors(), []);
  await assert.rejects(send(false));
});
