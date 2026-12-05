import assert from 'node:assert/strict';
import {
  createPrivateKey,
  createPublicKey,
  sign as opensslSign,
  verify as opensslVerify,
} from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  discountPricesV2,
  PromoRedemptionLedger,
} from '@gyblos/core/promo-codes';
import {
  CONTROL_METHODS,
  CONTROL_VERSION,
  PROMO_CODE,
  PROMO_CODE_CODES,
} from '@gyblos/protocol/constants';
import {
  controlRequestDigest,
  parseControlQuery,
} from '@gyblos/protocol/control-requests';
import {
  parsePromoCodeToken,
  PromoCodeError,
  signPromoCode,
  verifyPromoCode,
  type PromoCodePayload,
} from '@gyblos/protocol/promo-code';
import { signingBytes, type Signer } from '@gyblos/protocol/signing';

import { controlFixture } from './support/control-fixture';

const SEED_HEX =
  '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const privateKey = createPrivateKey({
  key: Buffer.concat([PKCS8_PREFIX, Buffer.from(SEED_HEX, 'hex')]),
  format: 'der',
  type: 'pkcs8',
});
const publicKey = createPublicKey(privateKey);
const PUBLIC_KEY_RAW = new Uint8Array(
  (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32),
);
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58Encode(bytes: Uint8Array): string {
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let text = '';
  while (value > 0n) {
    text = BASE58[Number(value % 58n)]! + text;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    text = `1${text}`;
  }
  return text || '1';
}
const OWNER = base58Encode(PUBLIC_KEY_RAW);
const signer: Signer = async (bytes) =>
  new Uint8Array(opensslSign(null, Buffer.from(bytes), privateKey));
const NOW = 1_800_000_000_000;
const payload: PromoCodePayload = {
  version: PROMO_CODE.version,
  owner: OWNER,
  nonce: 'ab'.repeat(PROMO_CODE.nonceBytes),
  expiresAt: NOW + 60_000,
  discountBps: 5000,
};

void test('a promo code signs and verifies locally against the owner key', async () => {
  const token = await signPromoCode(payload, signer);
  assert.ok(token.startsWith(`${PROMO_CODE.prefix}.`));
  assert.equal(token.split('.').length, 3);
  const parsed = parsePromoCodeToken(token);
  assert.deepEqual(parsed.payload, payload);
  assert.deepEqual(await verifyPromoCode(token, OWNER, NOW), payload);
});

void test('promo verification refuses a wrong owner, an expired code and a bad signature', async () => {
  const token = await signPromoCode(payload, signer);
  const other = await controlFixture();
  await assert.rejects(verifyPromoCode(token, other.context.owner, NOW), {
    name: 'PromoCodeError',
    code: PROMO_CODE_CODES.OWNER,
  });
  await assert.rejects(verifyPromoCode(token, OWNER, payload.expiresAt), {
    name: 'PromoCodeError',
    code: PROMO_CODE_CODES.EXPIRED,
  });
  const parts = token.split('.');
  const signature = parts[2]!;
  const middle = signature[10]!;
  const flipped = `${signature.slice(0, 10)}${middle === 'A' ? 'B' : 'A'}${signature.slice(11)}`;
  await assert.rejects(
    verifyPromoCode(`${parts[0]}.${parts[1]}.${flipped}`, OWNER, NOW),
    { name: 'PromoCodeError', code: PROMO_CODE_CODES.SIGNATURE },
  );
});

void test('malformed tokens and out-of-range discounts are invalid', async () => {
  for (const bad of [
    'nope',
    `wrong.${'AAAA'}.${'AAAA'}`,
    `${PROMO_CODE.prefix}.!!!.${'AAAA'}`,
    `${PROMO_CODE.prefix}.AAAA.AAAA.AAAA`,
  ])
    assert.throws(() => parsePromoCodeToken(bad), PromoCodeError);
  await assert.rejects(signPromoCode({ ...payload, discountBps: 0 }, signer), {
    name: 'PromoCodeError',
    code: PROMO_CODE_CODES.INVALID,
  });
  await assert.rejects(
    signPromoCode(
      { ...payload, discountBps: PROMO_CODE.maxDiscountBps + 1 },
      signer,
    ),
    { name: 'PromoCodeError', code: PROMO_CODE_CODES.INVALID },
  );
});

void test('the golden vector fixes the promo signing bytes and signature', async () => {
  const vector: {
    payload: PromoCodePayload;
    owner: string;
    signingBytesHex: string;
    signatureHex: string;
    token: string;
  } = JSON.parse(
    await readFile(
      new URL(
        import.meta.resolve('@gyblos/protocol/vectors/promo-code-v1.json'),
      ),
      'utf8',
    ),
  );
  const bytes = signingBytes(PROMO_CODE.domain, vector.payload);
  assert.equal(Buffer.from(bytes).toString('hex'), vector.signingBytesHex);
  assert.ok(
    opensslVerify(
      null,
      Buffer.from(bytes),
      publicKey,
      Buffer.from(vector.signatureHex, 'hex'),
    ),
  );
  assert.equal(vector.owner, OWNER);
  assert.equal(await signPromoCode(vector.payload, signer), vector.token);
  assert.deepEqual(
    await verifyPromoCode(vector.token, OWNER, NOW),
    vector.payload,
  );
});

void test('the offer query carries an optional promo code bound into the request digest', async () => {
  const fixture = await controlFixture();
  const token = await signPromoCode(payload, signer);
  const plain = parseControlQuery(fixture.request);
  assert.equal(plain.params.promoCode, undefined);
  const withCode = parseControlQuery({
    ...fixture.request,
    params: { ...fixture.request.params, promoCode: token },
  });
  assert.equal(withCode.params.promoCode, token);
  assert.notEqual(
    await controlRequestDigest(withCode),
    await controlRequestDigest(plain),
  );
  assert.equal(withCode.method, CONTROL_METHODS.OFFER);
  assert.equal(withCode.version, CONTROL_VERSION);
});

void test('discount math rounds up per-million atomics and 100% is fully free', () => {
  const prices = { inputAtomicPerMtok: '1000000', outputAtomicPerMtok: '2' };
  assert.deepEqual(discountPricesV2(prices, 10000), {
    inputAtomicPerMtok: '0',
    outputAtomicPerMtok: '0',
  });
  assert.deepEqual(discountPricesV2(prices, 5000), {
    inputAtomicPerMtok: '500000',
    outputAtomicPerMtok: '1',
  });
  assert.deepEqual(discountPricesV2(prices, 3333), {
    inputAtomicPerMtok: '666700',
    outputAtomicPerMtok: '2',
  });
  assert.deepEqual(discountPricesV2(prices, 1), {
    inputAtomicPerMtok: '999900',
    outputAtomicPerMtok: '2',
  });
});

void test('the redemption ledger binds one buyer per nonce, repeatably', () => {
  const ledger = new PromoRedemptionLedger();
  const buyerA = 'a'.repeat(64);
  const buyerB = 'b'.repeat(64);
  assert.equal(ledger.redeem(payload.nonce, buyerA, payload.expiresAt), true);
  assert.equal(ledger.redeem(payload.nonce, buyerA, payload.expiresAt), true);
  assert.equal(ledger.redeem(payload.nonce, buyerB, payload.expiresAt), false);
  assert.equal(ledger.bound(payload.nonce), buyerA);
  const restored = PromoRedemptionLedger.restore(ledger.snapshot(), NOW);
  assert.equal(
    restored.redeem(payload.nonce, buyerB, payload.expiresAt),
    false,
  );
  assert.equal(
    restored.redeem('cd'.repeat(16), buyerB, payload.expiresAt),
    true,
  );
});

void test('a partial discount keeps a one-atomic price payable and preserves a zero component', () => {
  const prices = { inputAtomicPerMtok: '1', outputAtomicPerMtok: '0' };
  assert.deepEqual(discountPricesV2(prices, 9999), prices);
});

void test('a non-JSON payload has the canonical invalid promo error', async () => {
  const parts = (await signPromoCode(payload, signer)).split('.');
  parts[1] = btoa('invalid');
  assert.throws(() => parsePromoCodeToken(parts.join('.')), {
    name: 'PromoCodeError',
    code: PROMO_CODE_CODES.INVALID,
  });
});
