import assert from 'node:assert/strict';
import {
  createPrivateKey,
  createPublicKey,
  sign as opensslSign,
} from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { FREE_CREDIT, FREE_CREDIT_CODES } from '@gyblos/protocol/constants';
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

const SEED_HEX =
  '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const OTHER_SEED_HEX =
  '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb';
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function keyPair(seedHex: string) {
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_PREFIX, Buffer.from(seedHex, 'hex')]),
    format: 'der',
    type: 'pkcs8',
  });
  const spki = createPublicKey(privateKey).export({
    format: 'der',
    type: 'spki',
  }) as Buffer;
  const raw = new Uint8Array(spki.subarray(-32));
  return { signer: signerFor(privateKey), address: base58Encode(raw) };
}

function signerFor(privateKey: ReturnType<typeof createPrivateKey>): Signer {
  return async (bytes) => new Uint8Array(opensslSign(null, bytes, privateKey));
}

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
  return text;
}

const grantKey = keyPair(SEED_HEX);
const buyer = keyPair(OTHER_SEED_HEX);
const seller = keyPair(
  '1111111111111111111111111111111111111111111111111111111111111111',
);
const GRANT_ID = 'abababababababababababababababab';
const USE_ID = '0102030405060708090a0b0c0d0e0f10';

const grant: FreeCreditGrantPayload = {
  version: FREE_CREDIT.version,
  grantId: GRANT_ID,
  buyer: buyer.address,
  budgetTokens: 2_000_000,
  valueUsdMicros: 10_000_000,
  priceUsdMicrosPerMillionTokens: 5_000_000,
  issuedAt: 1_800_000_000_000,
  expiresAt: 1_802_592_000_000,
};
const use: FreeCreditUsePayload = {
  grantId: GRANT_ID,
  useId: USE_ID,
  seller: seller.address,
  tokens: 4096,
};

async function expectCode(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof FreeCreditError);
    assert.equal(error.code, code);
    return true;
  });
}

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
  changed.budgetTokens = 9_000_000;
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
    { budgetTokens: 0 },
    { budgetTokens: 1.5 },
    { expiresAt: grant.issuedAt },
    { grantId: 'abc' },
    { buyer: 'not-an-address' },
    { version: 2 },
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

void test('a buyer use authorization verifies only with the buyer key and the exact tokens', async () => {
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
      { ...use, tokens: 8192 },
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
  const report = { useId: USE_ID, seller: seller.address, actualTokens: 1200 };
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
      { ...report, actualTokens: 1201 },
      seller.address,
      signature,
    ),
    false,
  );
  await expectCode(
    signFreeCreditMessage(
      'report',
      { ...report, actualTokens: -1 },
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
          .resolve('@gyblos/protocol/vectors/free-credit-grant-v1.json'),
      ),
      'utf8',
    ),
  ) as {
    payload: FreeCreditGrantPayload;
    signingBytesHex: string;
    grantAddress: string;
  };
  assert.equal(vector.grantAddress, grantKey.address);
  assert.deepEqual(vector.payload, grant);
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

void test('a claim token binds the device code and the buyer and verifies only with the Gyblos grant key', async () => {
  const claim = { deviceCode: 'device-synthetic', buyer: buyer.address };
  const token = await signFreeCreditClaim(
    claim,
    grantKey.signer,
    grantKey.address,
  );
  assert.deepEqual(await verifyFreeCreditClaim(token, grantKey.address), claim);
  await expectCode(
    verifyFreeCreditClaim(token, seller.address),
    FREE_CREDIT_CODES.SIGNATURE,
  );
});

void test('a claim token cannot be re-pointed at another buyer or read as a grant', async () => {
  const token = await signFreeCreditClaim(
    { deviceCode: 'device-synthetic', buyer: buyer.address },
    grantKey.signer,
    grantKey.address,
  );
  const [prefix, , signature] = token.split('.') as [string, string, string];
  const moved = JSON.stringify({
    buyer: seller.address,
    deviceCode: 'device-synthetic',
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
    { deviceCode: 'device-synthetic', buyer: buyer.address, extra: true },
    { deviceCode: 'device-synthetic', buyer: 'not-an-address' },
    { deviceCode: '', buyer: buyer.address },
  ];
  for (const claim of cases)
    await expectCode(
      signFreeCreditClaim(claim, grantKey.signer, grantKey.address),
      FREE_CREDIT_CODES.INVALID,
    );
  const token = await signFreeCreditClaim(
    { deviceCode: 'device-synthetic', buyer: buyer.address },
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

void test('a token whose payload bytes are not UTF-8 is refused as invalid before any signature check', async () => {
  const token = await signFreeCreditClaim(
    { deviceCode: 'device-synthetic', buyer: buyer.address },
    grantKey.signer,
    grantKey.address,
  );
  const [prefix, body, signature] = token.split('.');
  const bytes = Buffer.from(String(body), 'base64');
  bytes[bytes.indexOf('device-synthetic')] = 0xff;
  const forged = [prefix, bytes.toString('base64'), signature].join('.');
  await expectCode(
    verifyFreeCreditClaim(forged, grantKey.address),
    FREE_CREDIT_CODES.INVALID,
  );
});
