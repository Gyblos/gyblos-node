import assert from 'node:assert/strict';
import test from 'node:test';

import { createSignableMessage, generateKeyPairSigner } from '@solana/kit';

import {
  parsePromoRequest,
  parsePromoState,
  promoState,
} from '@gyblos/desktop/promo-model';
import { PROMO_CODE } from '@gyblos/protocol/constants';
import {
  parsePromoCodeToken,
  signPromoCode,
} from '@gyblos/protocol/promo-code';
import type { Signer } from '@gyblos/protocol/signing';

const NOW = 1_800_000_000_000;

async function signerFor() {
  const key = await generateKeyPairSigner();
  const signer: Signer = async (bytes) => {
    const signatures = await key.signMessages([createSignableMessage(bytes)]);
    return signatures[0]![key.address]!;
  };
  return { key, signer };
}

async function code(discountBps = 10000) {
  const { key, signer } = await signerFor();
  return signPromoCode(
    {
      version: PROMO_CODE.version,
      owner: key.address,
      nonce: 'ef'.repeat(PROMO_CODE.nonceBytes),
      expiresAt: NOW + 60_000,
      discountBps,
    },
    signer,
  );
}

void test('promoState carries the signed terms the Settings screen shows', async () => {
  const token = await code();
  const payload = parsePromoCodeToken(token).payload;
  assert.deepEqual(promoState(token, payload), {
    code: token,
    discountBps: PROMO_CODE.maxDiscountBps,
    expiresAt: NOW + 60_000,
  });
  assert.deepEqual(promoState(null, null), {
    code: null,
    discountBps: 0,
    expiresAt: 0,
  });
  assert.deepEqual(promoState(token, null), {
    code: token,
    discountBps: 0,
    expiresAt: 0,
  });
});

void test('parsePromoState accepts only bounded codes, discounts and expiry', async () => {
  const token = await code(2500);
  assert.deepEqual(
    parsePromoState({ code: token, discountBps: 2500, expiresAt: NOW }),
    { code: token, discountBps: 2500, expiresAt: NOW },
  );
  assert.deepEqual(
    parsePromoState({ code: null, discountBps: 0, expiresAt: 0 }),
    { code: null, discountBps: 0, expiresAt: 0 },
  );
  assert.equal(parsePromoState(null), null);
  assert.equal(
    parsePromoState({
      code: token,
      discountBps: PROMO_CODE.maxDiscountBps + 1,
      expiresAt: NOW,
    }),
    null,
  );
  assert.equal(
    parsePromoState({ code: 42, discountBps: 0, expiresAt: 0 }),
    null,
  );
  assert.equal(
    parsePromoState({
      code: 'x'.repeat(PROMO_CODE.maxTokenCharacters + 1),
      discountBps: 0,
      expiresAt: NOW,
    }),
    null,
  );
  assert.equal(
    parsePromoState({ code: token, discountBps: 0.5, expiresAt: NOW }),
    null,
  );
  assert.equal(
    parsePromoState({ code: token, discountBps: 0, expiresAt: -1 }),
    null,
  );
  assert.equal(parsePromoState({ code: token }), null);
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
