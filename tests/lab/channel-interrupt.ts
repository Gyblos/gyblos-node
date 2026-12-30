import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, writeSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { MessageChannel } from 'node:worker_threads';

import { createKeyPairSignerFromPrivateKeyBytes } from '@solana/kit';

import { batchSessionPathsIn } from '@gyblos/config/home-payments';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { openBuyerApiKeys } from '@gyblos/node/buyer-api-key-storage';
import {
  createBatchBuyer,
  createBatchSeller,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_KEY_CHARGE } from '@gyblos/protocol/buyer-api-keys';

import { sessionRig } from '../support/batch-session';
import { blockIntent } from '../support/session-block-intent';
import { crashOpeningProof } from './channel-crash-proof';

async function run() {
  const [, , root, cut] = process.argv;
  assert.ok(root && cut);
  const stop = (point: string) => {
    if (point === cut) process.exit(73);
  };
  const input = readFileSync(0);
  assert.equal(input.length, 96);
  const seeds = input.subarray(0, 64);
  const proof = input.subarray(64);
  const payer = await createKeyPairSignerFromPrivateKeyBytes(
    seeds.subarray(0, 32),
  );
  const authorizer = await createKeyPairSignerFromPrivateKeyBytes(
    seeds.subarray(32),
  );
  const env = { GYBLOS_HOME: root };
  const paths = batchSessionPathsIn(env, 'buyer');
  const stored = await inspectBatchSession(paths);
  assert.ok(stored);
  const { terms } = stored;
  const f = await sessionRig({ payer, authorizer, maxInFlight: 2 });
  await f.dispose();
  f.time(terms.expiresAt - 3600000);
  const buyer = await createBatchBuyer({
    ...f.buyerOptions,
    paths,
    terms,
    payer: {
      ...payer,
      signMessages: async (...args: Parameters<typeof payer.signMessages>) => {
        stop('before signature');
        const result = await payer.signMessages(...args);
        stop('after signature');
        stop('before voucher');
        return result;
      },
    },
  });
  const seller = await createBatchSeller({
    ...f.sellerOptions,
    terms,
    paths: batchSessionPathsIn(env, 'seller'),
    observeOpening: async (opening) =>
      opening.voucher?.channelId === stored.snapshot.channelId &&
      crashOpeningProof(opening).equals(proof),
  });
  const req = f.request(1);
  const peer = terms.buyerNodeId;
  const keys = await openBuyerApiKeys(env, {
    network: terms.network,
    mint: terms.mint,
    payer: terms.buyer,
  });
  const key = await keys.create('Interruption', '1000');
  const operation = keys.operation(key.id);
  await operation.reserve({ ...req, sellerNodeId: terms.sellerNodeId });
  await buyer.beginBlocks(req);
  await seller.reserveBlocks(req, peer);
  const engine = createOpenAiEngine({
    base: 'http://127.0.0.1:18498/v1',
    model: 'local-gguf',
    contextTokens: 2048,
    recountable: false,
  });
  writeSync(1, 'G');
  const answer = await engine.generate({
    prompt: 'Say blue',
    maxTokens: 4,
    signal: AbortSignal.timeout(10000),
  });
  assert.ok(answer.text.length);
  const intent = blockIntent(req, 0, '30', true);
  stop('before seller intent');
  await seller.checkpoint(intent);
  stop('after seller intent');
  let checks = 0;
  const voucher = await buyer.approveBlock(intent, '30', () => {
    checks++;
    if (checks === 1) stop('before buyer intent');
    if (checks === 2) stop('after buyer intent');
    if (checks === 3) stop('after voucher');
  });
  const { port1, port2 } = new MessageChannel();
  const sent = once(port2, 'message');
  stop('before send');
  port1.postMessage(voucher);
  stop('after send');
  const received: unknown = (await sent)[0];
  assert.ok(isDeepStrictEqual(received, voucher));
  stop('before acceptance');
  await seller.acceptBlock(intent, voucher, peer);
  stop('after acceptance');
  stop('before ACK');
  await buyer.acknowledgeBlock(intent);
  stop('after ACK');
  stop('before ledger');
  await operation.complete(
    intent.bill.chargedAtomic,
    BUYER_KEY_CHARGE.APPROVED,
  );
  stop('after ledger');
  throw new Error('Unknown cut');
}
void run().catch(() => process.exit(1));
