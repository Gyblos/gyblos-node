import assert from 'node:assert/strict';
import test from 'node:test';

import {
  blockhash,
  generateKeyPairSigner,
  getSignatureFromTransaction,
  getTransactionDecoder,
} from '@solana/kit';

import { uptoSend, type UptoSendRpc } from '../src/index';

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
