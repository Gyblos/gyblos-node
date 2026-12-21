import assert from 'node:assert/strict';
import {
  createPrivateKey,
  createPublicKey,
  sign as opensslSign,
} from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  FREE_CREDIT,
  FREE_CREDIT_CODES,
  MODEL_IDS,
} from '@gyblos/protocol/constants';
import {
  FreeCreditError,
  parseFreeCreditToken,
  signFreeCreditClaim,
  signFreeCreditGrant,
  signFreeCreditMessage,
  verifyFreeCreditClaim,
  verifyFreeCreditGrant,
  verifyFreeCreditMessage,
  type FreeCreditGrantPayload,
  type FreeCreditUsePayload,
} from '@gyblos/protocol/free-credit';
import { signingBytes, type Signer } from '@gyblos/protocol/signing';

import {
  buyer,
  expectCode,
  grantKey,
  seller,
} from './support/free-credit-protocol-keys';

const GRANT_ID = 'abababababababababababababababab';
const USE_ID = '0102030405060708090a0b0c0d0e0f10';

const grant: FreeCreditGrantPayload = {
  version: FREE_CREDIT.version,
  grantId: GRANT_ID,
  buyer: buyer.address,
  valueUsdMicros: 10_000_000,
  issuedAt: 1_800_000_000_000,
};
const use: FreeCreditUsePayload = {
  grantId: GRANT_ID,
  useId: USE_ID,
  seller: seller.address,
  modelId: MODEL_IDS.KIMI_K3,
  inputUsdMicrosPerMillion: 3744000,
  outputUsdMicrosPerMillion: 18720000,
  maxUsdMicros: 4096,
};

void test('a signed grant token verifies and parses back to the same payload', async () => {
  const token = await signFreeCreditGrant(
    grant,
    grantKey.signer,
    grantKey.address,
  );
  assert.ok(token.startsWith(`${FREE_CREDIT.prefix}.`));
  assert.deepEqual(await verifyFreeCreditGrant(token, grantKey.address), grant);
  assert.deepEqual(parseFreeCreditToken(token).payload, grant);
});

void test('a grant token is refused when a verifier holds another grant key', async () => {
  const token = await signFreeCreditGrant(
    grant,
    grantKey.signer,
    grantKey.address,
  );
  await expectCode(
    verifyFreeCreditGrant(token, buyer.address),
    FREE_CREDIT_CODES.SIGNATURE,
  );
});

void test('a grant token whose payload was changed is refused as a bad signature', async () => {
  const token = await signFreeCreditGrant(
    grant,
    grantKey.signer,
    grantKey.address,
  );
  const [prefix, payload, signature] = token.split('.') as [
    string,
    string,
    string,
  ];
  const changed = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
  changed.valueUsdMicros = 9_000_000;
  const forged = [
    prefix,
    Buffer.from(JSON.stringify(changed)).toString('base64'),
    signature,
  ].join('.');
  await expectCode(
    verifyFreeCreditGrant(forged, grantKey.address),
    FREE_CREDIT_CODES.SIGNATURE,
  );
});

void test('malformed grant tokens are refused as invalid before any signature check', async () => {
  const token = await signFreeCreditGrant(
    grant,
    grantKey.signer,
    grantKey.address,
  );
  const [prefix, payload, signature] = token.split('.') as [
    string,
    string,
    string,
  ];
  const cases = [
    'gyblos-promo-v1.' + payload + '.' + signature,
    `${prefix}.${payload}`,
    `${prefix}.${payload}.AAAA`,
    `${prefix}.${payload}.${signature}.extra`,
    `${prefix}.!!!.${signature}`,
  ];
  for (const candidate of cases)
    await expectCode(
      verifyFreeCreditGrant(candidate, grantKey.address),
      FREE_CREDIT_CODES.INVALID,
    );
});

void test('grant payloads outside the documented bounds are refused as invalid', async () => {
  const cases: Array<Record<string, unknown>> = [
    { valueUsdMicros: 0 },
    { valueUsdMicros: 1.5 },
    { expiresAt: grant.issuedAt },
    { grantId: 'abc' },
    { buyer: 'not-an-address' },
    { version: 1 },
    { unknown: true },
  ];
  for (const change of cases)
    await expectCode(
      signFreeCreditGrant(
        { ...grant, ...change },
        grantKey.signer,
        grantKey.address,
      ),
      FREE_CREDIT_CODES.INVALID,
    );
});

void test('a buyer use authorization verifies only with the buyer key and the exact maximum cost', async () => {
  const signature = await signFreeCreditMessage('use', use, buyer.signer);
  assert.equal(
    await verifyFreeCreditMessage('use', use, buyer.address, signature),
    true,
  );
  assert.equal(
    await verifyFreeCreditMessage('use', use, seller.address, signature),
    false,
  );
  assert.equal(
    await verifyFreeCreditMessage(
      'use',
      { ...use, maxUsdMicros: 8192 },
      buyer.address,
      signature,
    ),
    false,
  );
});

void test('a signature for one message kind does not verify as another', async () => {
  const signature = await signFreeCreditMessage('use', use, buyer.signer);
  assert.equal(
    await verifyFreeCreditMessage('reserve', use, buyer.address, signature),
    false,
  );
});

void test('a seller report authorization binds the seller and the actual tokens', async () => {
  const report = {
    useId: USE_ID,
    seller: seller.address,
    outputTokens: 1,
    inputTokens: 1200,
  };
  const signature = await signFreeCreditMessage(
    'report',
    report,
    seller.signer,
  );
  assert.equal(
    await verifyFreeCreditMessage('report', report, seller.address, signature),
    true,
  );
  assert.equal(
    await verifyFreeCreditMessage(
      'report',
      { ...report, inputTokens: 1201 },
      seller.address,
      signature,
    ),
    false,
  );
  await expectCode(
    signFreeCreditMessage(
      'report',
      { ...report, inputTokens: -1 },
      seller.signer,
    ),
    FREE_CREDIT_CODES.INVALID,
  );
});

void test('the signing bytes for a grant match the golden vector', async () => {
  const vector = JSON.parse(
    await readFile(
      new URL(
        import.meta
          .resolve('@gyblos/protocol/vectors/free-credit-grant-v2.json'),
      ),
      'utf8',
    ),
  ) as {
    payload: FreeCreditGrantPayload;
    signingBytesHex: string;
    token: string;
    grantAddress: string;
  };
  assert.equal(vector.grantAddress, grantKey.address);
  assert.deepEqual(vector.payload, grant);
  assert.deepEqual(
    await verifyFreeCreditGrant(vector.token, grantKey.address),
    grant,
  );
  assert.equal(
    Buffer.from(signingBytes(FREE_CREDIT.messages.grant, grant)).toString(
      'hex',
    ),
    vector.signingBytesHex,
  );
});

void test('a grant token whose payload is not canonical JSON is refused even when the signature matches the canonical bytes', async () => {
  const token = await signFreeCreditGrant(
    grant,
    grantKey.signer,
    grantKey.address,
  );
  const [prefix, payloadPart, signature] = token.split('.') as [
    string,
    string,
    string,
  ];
  const pretty = JSON.stringify(
    JSON.parse(Buffer.from(payloadPart, 'base64').toString('utf8')),
    null,
    2,
  );
  const respaced = [
    prefix,
    Buffer.from(pretty, 'utf8').toString('base64'),
    signature,
  ].join('.');
  await expectCode(
    verifyFreeCreditGrant(respaced, grantKey.address),
    FREE_CREDIT_CODES.INVALID,
  );
});

void test('a claim token binds account age, account id and buyer and verifies only with the authentication key', async () => {
  const claim = {
    accountId: 42,
    claim: true,
    offerDigest: 'ab'.repeat(32),
    createdAt: 1,
    issuedAt: 2,
    buyer: buyer.address,
  };
  const token = await signFreeCreditClaim(claim, grantKey.signer);
  assert.deepEqual(await verifyFreeCreditClaim(token, grantKey.address), claim);
  await expectCode(
    verifyFreeCreditClaim(token, seller.address),
    FREE_CREDIT_CODES.SIGNATURE,
  );
});

void test('a claim token cannot be re-pointed at another buyer or read as a grant', async () => {
  const token = await signFreeCreditClaim(
    {
      accountId: 42,
      claim: true,
      offerDigest: 'ab'.repeat(32),
      createdAt: 1,
      issuedAt: 2,
      buyer: buyer.address,
    },
    grantKey.signer,
  );
  const [prefix, , signature] = token.split('.') as [string, string, string];
  const moved = JSON.stringify({
    accountId: 42,
    buyer: seller.address,
    claim: true,
    createdAt: 1,
    issuedAt: 2,
    offerDigest: 'ab'.repeat(32),
  });
  const forged = [
    prefix,
    Buffer.from(moved, 'utf8').toString('base64'),
    signature,
  ].join('.');
  await expectCode(
    verifyFreeCreditClaim(forged, grantKey.address),
    FREE_CREDIT_CODES.SIGNATURE,
  );
  await expectCode(
    verifyFreeCreditGrant(token, grantKey.address),
    FREE_CREDIT_CODES.INVALID,
  );
});

void test('claim payloads with extra fields, a malformed buyer or a non-canonical encoding are refused', async () => {
  const cases: Array<Record<string, unknown>> = [
    {
      accountId: 42,
      claim: true,
      offerDigest: 'ab'.repeat(32),
      createdAt: 1,
      issuedAt: 2,
      buyer: buyer.address,
      extra: true,
    },
    {
      accountId: 42,
      claim: true,
      offerDigest: 'ab'.repeat(32),
      createdAt: 1,
      issuedAt: 2,
      buyer: 'not-an-address',
    },
    {
      accountId: 0,
      claim: true,
      offerDigest: 'ab'.repeat(32),
      createdAt: 1,
      issuedAt: 2,
      buyer: buyer.address,
    },
  ];
  for (const claim of cases)
    await expectCode(
      signFreeCreditClaim(claim, grantKey.signer),
      FREE_CREDIT_CODES.INVALID,
    );
  const token = await signFreeCreditClaim(
    {
      accountId: 42,
      claim: true,
      offerDigest: 'ab'.repeat(32),
      createdAt: 1,
      issuedAt: 2,
      buyer: buyer.address,
    },
    grantKey.signer,
  );
  const [prefix, payloadPart, signature] = token.split('.') as [
    string,
    string,
    string,
  ];
  const pretty = JSON.stringify(
    JSON.parse(Buffer.from(payloadPart, 'base64').toString('utf8')),
    null,
    2,
  );
  await expectCode(
    verifyFreeCreditClaim(
      [prefix, Buffer.from(pretty, 'utf8').toString('base64'), signature].join(
        '.',
      ),
      grantKey.address,
    ),
    FREE_CREDIT_CODES.INVALID,
  );
});
