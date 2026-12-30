import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { rm } from 'node:fs/promises';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { createKeyPairSignerFromPrivateKeyBytes } from '@solana/kit';
import { isBatchPayload } from '@x402/svm';

import { openBuyerApiKeys } from '@gyblos/node/buyer-api-key-storage';
import {
  createBatchBuyer,
  createBatchSeller,
} from '@gyblos/payments-upto/batch-session';

import { sessionRig } from '../support/batch-session';
import { crashOpeningProof, crashProfile } from './channel-crash-proof';
import { localEngine } from './channel-engines';
import { validatorChannel } from './channel-validator';

const profile = crashProfile(process.env.GYBLOS_LAB_CRASH_VALIDATOR);
const timeout = 160000;

void test(
  'R01 restart both peers and the key ledger at every approval boundary',
  { timeout: profile.all ? 16 * timeout : timeout },
  async (t) => {
    if (!profile.all) await localEngine(t, false);
    const steps = [
      'seller intent',
      'buyer intent',
      'signature',
      'voucher',
      'send',
      'acceptance',
      'ACK',
      'ledger',
    ];
    for (const step of steps)
      for (const edge of ['before', 'after']) {
        const cut = edge + ' ' + step;
        await t.test(cut, { timeout }, async (sub) => {
          if (profile.all) await localEngine(sub, false);
          const seeds = randomBytes(64);
          const payer = await createKeyPairSignerFromPrivateKeyBytes(
            seeds.subarray(0, 32),
          );
          const authorizer = await createKeyPairSignerFromPrivateKeyBytes(
            seeds.subarray(32),
          );
          const f = profile.validator(cut)
            ? await validatorChannel(
                sub,
                '12'.repeat(32),
                '34'.repeat(32),
                true,
                2,
                { signers: { payer, authorizer } },
              )
            : await sessionRig({ payer, authorizer, maxInFlight: 2 });
          if ('calls' in f) {
            t.after(() => rm(f.root, { recursive: true, force: true }));
            sub.after(f.dispose);
          }
          const payload = await f.buyer.open(undefined, true);
          if ('calls' in f) await f.seller().open(payload);
          const channel = f.buyer.snapshot().channelId;
          const opening: unknown = JSON.parse(payload);
          assert.ok(isBatchPayload(opening) && opening.type === 'deposit');
          assert.equal(opening.voucher?.channelId, channel);
          const observing = performance.now();
          const deadline = observing + 45000;
          while (
            !(await f.sellerOptions.observeOpening(opening, f.terms, true))
          ) {
            assert.ok(
              !('calls' in f) && performance.now() < deadline,
              'Unconfirmed opening',
            );
            await delay(250, undefined, { signal: sub.signal });
          }
          if (!('calls' in f))
            sub.diagnostic(
              'Opening proof wait ms ' +
                Math.round(performance.now() - observing),
            );
          const openingProof = crashOpeningProof(opening);
          await f.buyer.dispose();
          await f.seller().dispose();
          const child = spawn(
            process.execPath,
            ['--import', 'tsx', 'tests/lab/channel-interrupt.ts', f.root, cut],
            {
              env: {
                PATH: process.env.PATH,
                HOME: f.root,
                TMPDIR: f.root,
                GYBLOS_HOME: f.root,
                GYBLOS_LAB_HOME: process.env.GYBLOS_LAB_HOME,
              },
              stdio: ['pipe', 'pipe', 'inherit'],
              timeout: 20000,
            },
          );
          const exited = once(child, 'close');
          let generations = 0;
          child.stdout.on('data', (part: Buffer) => {
            generations += part.length;
          });
          child.stdin.end(Buffer.concat([seeds, openingProof]));
          assert.equal((await exited)[0], 73);
          assert.equal(generations, 1);
          const buyer = await createBatchBuyer(f.buyerOptions);
          sub.after(() => buyer.dispose());
          const seller = await createBatchSeller(f.sellerOptions);
          sub.after(() => seller.dispose());
          const { terms } = f;
          const keys = await openBuyerApiKeys(
            { GYBLOS_HOME: f.root },
            { network: terms.network, mint: terms.mint, payer: terms.buyer },
          );
          sub.after(() => keys.close());
          const ledger = await keys.snapshot();
          const posted = cut === 'after ledger';
          assert.equal(ledger.keys.length, 1);
          assert.equal(ledger.keys[0]?.spentAtomic, posted ? '30' : '0');
          assert.equal(ledger.keys[0]?.reservedAtomic, posted ? '0' : '200');
          assert.equal(ledger.blocked, !posted);
          const done = steps.indexOf(step) + (edge === 'after' ? 1 : 0);
          const signed = done > steps.indexOf('voucher');
          const accepted = done > steps.indexOf('acceptance');
          const acknowledged = done > steps.indexOf('ACK');
          assert.equal(buyer.snapshot().cumulativeAtomic, signed ? '30' : '0');
          assert.equal(
            seller.snapshot().cumulativeAtomic,
            accepted ? '30' : '0',
          );
          const proof = await buyer.recoverBlockApproval();
          assert.equal(Boolean(proof), signed && !acknowledged);
          if (proof) {
            await seller.acceptBlock(
              proof.intent,
              proof.voucher,
              terms.buyerNodeId,
            );
            await buyer.acknowledgeBlock(proof.intent);
          }
          assert.equal(await buyer.recoverBlockApproval(), undefined);
          for (const side of [seller, buyer]) {
            assert.equal(side.snapshot().channelId, channel);
            assert.equal(side.snapshot().cumulativeAtomic, signed ? '30' : '0');
          }
          if ('calls' in f) assert.deepEqual(f.calls, ['deposit']);
          const settlement = await seller.close();
          assert.equal(settlement.chargedAtomic, signed ? '30' : '0');
          assert.ok(settlement.refundedAtomic !== null);
          assert.equal(
            BigInt(settlement.refundedAtomic),
            BigInt(terms.depositAtomic) - (signed ? 30n : 0n),
          );
          assert.equal(
            (await buyer.reconcile(f.sellerOptions.observe))?.chargedAtomic,
            settlement.chargedAtomic,
          );
          assert.equal(buyer.snapshot().reservedAtomic, '0');
          assert.equal(
            (await keys.snapshot()).keys[0]?.spentAtomic,
            posted ? '30' : '0',
          );
          if (!('calls' in f))
            sub.diagnostic(
              'Validator charge ' +
                settlement.chargedAtomic +
                ', returned ' +
                settlement.refundedAtomic,
            );
        });
      }
  },
);
