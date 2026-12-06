import assert from 'node:assert/strict';
import test from 'node:test';

import {
  parsePromoOutcome,
  parsePromoRequest,
  parsePromoState,
  parsePromoTerms,
  PROMO_REASON,
  promoDiscount,
  promoExpiry,
  promoState,
} from '@gyblos/desktop/promo-model';
import { PROMO_CODE } from '@gyblos/protocol/constants';
import { parsePromoCodeToken } from '@gyblos/protocol/promo-code';

import {
  makeCode,
  PROMO_EXPIRY,
  PROMO_NOW,
  signerFor,
} from './support/promo-code';

const NOW = PROMO_NOW;
const EXPIRY = PROMO_EXPIRY;

async function code(
  discountBps = PROMO_CODE.maxDiscountBps,
  expiresAt = EXPIRY,
) {
  const { key, signer } = await signerFor();
  return makeCode(signer, key.address, discountBps, expiresAt);
}

void test('promoState separates an empty home from a saved code', async () => {
  const token = await code();
  const payload = parsePromoCodeToken(token).payload;
  assert.deepEqual(promoState(null, NOW), {
    saved: false,
    discountBps: 0,
    expiresAt: 0,
    expired: false,
  });
  assert.deepEqual(promoState(payload, NOW), {
    saved: true,
    discountBps: PROMO_CODE.maxDiscountBps,
    expiresAt: EXPIRY,
    expired: false,
  });
  assert.deepEqual(promoState(payload, EXPIRY + 1), {
    saved: true,
    discountBps: PROMO_CODE.maxDiscountBps,
    expiresAt: EXPIRY,
    expired: true,
  });
});

void test('parsePromoTerms reads the sidecar terms and nothing else', () => {
  assert.deepEqual(
    parsePromoTerms({ terms: { discountBps: 2500, expiresAt: EXPIRY } }),
    {
      discountBps: 2500,
      expiresAt: EXPIRY,
    },
  );
  assert.equal(parsePromoTerms({ terms: null }), null);
  assert.equal(
    parsePromoTerms({ terms: { discountBps: -1, expiresAt: EXPIRY } }),
    null,
  );
  assert.equal(parsePromoTerms({ terms: { discountBps: 0 } }), null);
  assert.equal(
    parsePromoTerms({
      terms: { discountBps: 0, expiresAt: EXPIRY, code: 'x' },
    }),
    null,
  );
  assert.equal(parsePromoTerms({}), null);
  assert.equal(parsePromoTerms(null), null);
});

void test('parsePromoState accepts only bounded states', () => {
  assert.deepEqual(
    parsePromoState({
      saved: true,
      discountBps: 2500,
      expiresAt: EXPIRY,
      expired: false,
    }),
    { saved: true, discountBps: 2500, expiresAt: EXPIRY, expired: false },
  );
  assert.equal(parsePromoState(null), null);
  assert.equal(
    parsePromoState({
      saved: true,
      discountBps: -1,
      expiresAt: EXPIRY,
      expired: false,
    }),
    null,
  );
  assert.equal(
    parsePromoState({
      saved: true,
      discountBps: PROMO_CODE.maxDiscountBps + 1,
      expiresAt: EXPIRY,
      expired: false,
    }),
    null,
  );
  assert.equal(
    parsePromoState({
      saved: true,
      discountBps: 0,
      expiresAt: -1,
      expired: false,
    }),
    null,
  );
  assert.equal(
    parsePromoState({
      saved: 'yes',
      discountBps: 0,
      expiresAt: 0,
      expired: false,
    }),
    null,
  );
  assert.equal(
    parsePromoState({ saved: true, discountBps: 0, expiresAt: 0 }),
    null,
  );
});

void test('parsePromoOutcome reports saved state or a closed reason', () => {
  const state = {
    saved: true,
    discountBps: 10000,
    expiresAt: EXPIRY,
    expired: false,
  };
  assert.deepEqual(parsePromoOutcome({ ok: true, state }), { ok: true, state });
  assert.deepEqual(
    parsePromoOutcome({ ok: false, reason: PROMO_REASON.NOT_INITIALIZED }),
    {
      ok: false,
      reason: 'not-initialized',
    },
  );
  assert.deepEqual(
    parsePromoOutcome({ ok: false, reason: PROMO_REASON.REJECTED }),
    {
      ok: false,
      reason: 'rejected',
    },
  );
  assert.deepEqual(
    parsePromoOutcome({ ok: false, reason: PROMO_REASON.UNAVAILABLE }),
    {
      ok: false,
      reason: 'unavailable',
    },
  );
  assert.equal(parsePromoOutcome({ ok: false, reason: 'other' }), null);
  assert.equal(parsePromoOutcome({ ok: true, state: null }), null);
  assert.equal(parsePromoOutcome(null), null);
  assert.equal(parsePromoOutcome({ ok: true }), null);
  assert.equal(
    parsePromoOutcome({ ok: true, state, reason: 'rejected' }),
    null,
  );
});

void test('parsePromoRequest trims a code and refuses anything but a code or clear', async () => {
  const token = await code();
  assert.deepEqual(parsePromoRequest({ code: '  ' + token + '  ' }), {
    code: token,
  });
  assert.deepEqual(parsePromoRequest({ code: null }), { code: null });
  assert.equal(parsePromoRequest({ code: '   ' }), null);
  assert.equal(parsePromoRequest({ code: 7 }), null);
  assert.equal(
    parsePromoRequest({ code: 'x'.repeat(PROMO_CODE.maxTokenCharacters + 1) }),
    null,
  );
  assert.equal(parsePromoRequest({}), null);
  assert.equal(parsePromoRequest('clear'), null);
});

void test('the section labels a saved, discounted and expired code', () => {
  assert.equal(
    promoDiscount({
      saved: false,
      discountBps: 0,
      expiresAt: 0,
      expired: false,
    }),
    'None',
  );
  assert.equal(
    promoDiscount({
      saved: true,
      discountBps: 10000,
      expiresAt: EXPIRY,
      expired: false,
    }),
    'Free',
  );
  assert.equal(
    promoDiscount({
      saved: true,
      discountBps: 2500,
      expiresAt: EXPIRY,
      expired: false,
    }),
    '-25%',
  );
  assert.equal(
    promoDiscount({
      saved: true,
      discountBps: 1250,
      expiresAt: EXPIRY,
      expired: false,
    }),
    '-12.5%',
  );
  assert.equal(
    promoDiscount({
      saved: true,
      discountBps: 10000,
      expiresAt: EXPIRY,
      expired: true,
    }),
    'Expired',
  );
  assert.equal(
    promoExpiry({ saved: false, discountBps: 0, expiresAt: 0, expired: false }),
    null,
  );
  assert.match(
    promoExpiry({
      saved: true,
      discountBps: 10000,
      expiresAt: EXPIRY,
      expired: false,
    }) ?? '',
    /2027/,
  );
});
