import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';

import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { FILE_MODES } from '@gyblos/config';

import { CHAT_ROOMY_CEILINGS } from './cli-e2e-chat';
import type { CliE2eHost } from './cli-e2e-host';
import { paidReply } from './cli-e2e-seller-failures';

type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;
type Seller = Awaited<ReturnType<CliE2eHost['seller']>>;

export const PROMO_QUESTION = 'synthetic question about a code';
export const PROMO_LISTED_CHARGE = '728';
export const PROMO_HALF_CHARGE = '364';

export function roomyPrices(config: BuyerSelectionConfig) {
  config.request.priceCeilings = CHAT_ROOMY_CEILINGS;
}

export async function promoAnswer(buyer: Buyer) {
  await buyer.start();
  const reply = await buyer.ask(PROMO_QUESTION);
  const stopped = await buyer.current().stop();
  assert.equal(stopped.code, 0, stopped.stderr);
  return { reply, output: stopped.stdout + stopped.stderr };
}

export async function promoPaid(buyer: Buyer) {
  const { reply, output } = await promoAnswer(buyer);
  assert.equal(reply.error, undefined, paidReply(buyer, reply));
  const notices = output
    .split('\n')
    .filter((line) => /promo code|lowered its price/.test(line));
  return { charge: reply.payment?.approvedAtomic, notices };
}

export async function promoCharge(buyer: Buyer) {
  const { reply } = await promoAnswer(buyer);
  assert.equal(reply.error, undefined, paidReply(buyer, reply));
  return reply.execution === 'free' ? 'free' : reply.payment?.approvedAtomic;
}

export async function requirePromo(seller: Seller) {
  const path = seller.env.GYBLOS_CONFIG!;
  const config = await readFile(path, 'utf8');
  const gated = config.replace(
    'per_buyer_cap = 1000 }',
    'per_buyer_cap = 1000, promo_required = true }',
  );
  assert.notEqual(gated, config);
  await seller.current().stop();
  await writeFile(path, gated, { mode: FILE_MODES.privateFile });
  await seller.start();
}

export async function mintPromo(
  seller: Seller,
  discountBps: number,
  days: number,
) {
  const minted = await seller.run([
    'seller',
    'promo',
    'mint',
    '1',
    String(discountBps),
    String(days),
  ]);
  assert.equal(minted.code, 0, minted.stderr);
  const [code, ...rest] = minted.stdout.trim().split('\n');
  assert.deepEqual(rest, []);
  assert.match(code!, /^gyblos-promo-v1\./);
  return code!;
}

export async function redeemedPromos(seller: Seller) {
  const list = await seller.run(['seller', 'promo', 'list', '--json']);
  assert.equal(list.code, 0, list.stderr);
  const document = JSON.parse(list.stdout) as {
    data: { discountBps: number; redeemed: number }[];
  };
  return document.data.map((row) => [row.discountBps, row.redeemed]);
}

export async function savePromo(buyer: Buyer, code: string) {
  const saved = await buyer.run(['buyer', 'code', code]);
  assert.deepEqual(
    [saved.code, saved.stdout, saved.stderr],
    [0, 'Promo code saved. Restart the buyer to apply it.\n', ''],
  );
}
