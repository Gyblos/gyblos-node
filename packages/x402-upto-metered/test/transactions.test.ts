import assert from 'node:assert/strict';
import test from 'node:test';

import {
  blockhash,
  createSolanaRpcFromTransport,
  generateKeyPairSigner,
  getSignatureFromTransaction,
  getTransactionDecoder,
} from '@solana/kit';

import { UPTO_ERROR_CODES, uptoSend, type UptoSendRpc } from '../src/index';

for (const variant of [
  'missing err',
  'invalid err',
  'missing custom code',
  'contradictory success',
  'contradictory failure',
  'missing confirmation',
  'null confirmation',
  'success',
]) {
  void test(`first transaction poll retains the signature for ${variant}`, async () => {
    const outcome: { err: unknown; confirmationStatus: 'confirmed' | null } = {
      err: null,
      confirmationStatus: 'confirmed',
    };
    if (variant === 'missing err') Reflect.deleteProperty(outcome, 'err');
    if (variant === 'invalid err') outcome.err = { unknown: true };
    if (variant === 'missing custom code')
      outcome.err = { InstructionError: [0, 'Custom'] };
    if (variant === 'contradictory success')
      Reflect.set(outcome, 'status', { Err: 'BlockhashNotFound' });
    if (variant === 'contradictory failure') {
      outcome.err = 'BlockhashNotFound';
      Reflect.set(outcome, 'status', { Ok: null });
    }
    if (variant === 'missing confirmation') {
      outcome.err = 'BlockhashNotFound';
      Reflect.deleteProperty(outcome, 'confirmationStatus');
    }
    if (variant === 'null confirmation') {
      outcome.err = 'BlockhashNotFound';
      outcome.confirmationStatus = null;
    }
    const sent: string[] = [];
    let polls = 0;
    const rpc: UptoSendRpc = {
      getLatestBlockhash: () => ({
        send: async () => ({
          value: {
            blockhash: blockhash('1'.repeat(32)),
            lastValidBlockHeight: 100n,
          },
        }),
      }),
      sendTransaction: (wire) => ({
        send: async () => {
          const signature = getSignatureFromTransaction(
            getTransactionDecoder().decode(Buffer.from(wire, 'base64')),
          );
          sent.push(signature);
          return signature;
        },
      }),
      getSignatureStatuses: () => ({
        send: async () => {
          polls++;
          return { value: [outcome] };
        },
      }),
    };
    const result = await uptoSend(
      rpc,
      await generateKeyPairSigner(),
      [],
      async () => {},
    );
    assert.equal(polls, 1);
    assert.equal(sent.length, 1);
    assert.equal(result.transaction, sent[0]);
    assert.equal(result.confirmed, variant === 'success');
  });
}

async function sendRefused(data?: unknown) {
  const sent: string[] = [];
  const rpc = createSolanaRpcFromTransport(
    async <T>({ payload }: { payload: unknown }) => {
      const { id, method, params } = payload as {
        id: string;
        method: string;
        params: unknown[];
      };
      if (method === 'getLatestBlockhash')
        return {
          jsonrpc: '2.0',
          id,
          result: {
            context: { slot: 1n },
            value: { blockhash: '1'.repeat(32), lastValidBlockHeight: 100n },
          },
        } as T;
      assert.equal(method, 'sendTransaction');
      const signature = getSignatureFromTransaction(
        getTransactionDecoder().decode(
          Buffer.from(String(params[0]), 'base64'),
        ),
      );
      sent.push(signature);
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32002, message: 'refused', data },
      } as T;
    },
  );
  const outcome = uptoSend(
    rpc,
    await generateKeyPairSigner(),
    [],
    async () => {},
  );
  return { outcome, sent };
}

void test('a preflight refusal with its simulation result is a chain rejection', async () => {
  const { outcome } = await sendRefused({
    err: 'BlockhashNotFound',
    logs: [],
  });
  await assert.rejects(outcome, { code: UPTO_ERROR_CODES.CHAIN_REJECTED });
});

void test('a preflight refusal without a simulation result leaves the transaction uncertain', async () => {
  for (const data of [
    undefined,
    null,
    'refused',
    {},
    { logs: [] },
    { err: null },
  ]) {
    const { outcome, sent } = await sendRefused(data);
    const result = await outcome;
    assert.equal(sent.length, 1);
    assert.deepEqual(result, { transaction: sent[0], confirmed: false });
  }
});
