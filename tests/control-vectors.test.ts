// Checks v2 contracts against an independent Node/OpenSSL vector; v1 vectors remain untouched.
import assert from 'node:assert/strict';
import {
  createHash,
  createPublicKey,
  verify as opensslVerify,
} from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  CONTROL_ACCESS_VERSION,
  CONTROL_CODES,
  CONTROL_DOMAINS,
  CONTROL_LIMITS,
  CONTROL_METHODS,
  CONTROL_VERSION,
  EXECUTION_PROFILES,
  PUBLIC_RECORD_KINDS,
  PUBLIC_V2_DOMAINS,
} from '@gyblos/protocol/constants';
import {
  ControlFrameReader,
  encodeControlFrame,
} from '@gyblos/protocol/control-framing';
import {
  controlRequestDigest,
  parseControlExchange,
  parseOfferQuery,
} from '@gyblos/protocol/control-requests';
import { parseControlResponse } from '@gyblos/protocol/control-response';
import type { PublicCatalogV2 } from '@gyblos/protocol/control-types';
import { offerDigestV2, verifyOfferV2 } from '@gyblos/protocol/offer-v2';
import {
  catalogDigestV2,
  parsePublicV2,
  verifyPublicV2,
} from '@gyblos/protocol/public-v2';
import { signingBytes } from '@gyblos/protocol/signing';

interface Vector {
  nodePublicKeyHex: string;
  ownerPublicKeyHex: string;
  records: { record: unknown; signature: string }[];
  catalogDigest: string;
  request: unknown;
  requestDigest: string;
  requestSigningHex: string;
  requestFrameHex: string;
  signedOffer: {
    offer: { owner: string; nodeId: string; issuedAt: number };
    signature: string;
  };
  offerSigningHex: string;
}
void test('control v2 golden bytes, request digest and frame match an independent oracle', async () => {
  const vector: Vector = JSON.parse(
    await readFile(
      new URL(
        import.meta.resolve('@gyblos/protocol/vectors/control-v2-mtok.json'),
      ),
      'utf8',
    ),
  );
  assert.equal(
    await controlRequestDigest(vector.request),
    vector.requestDigest,
  );
  assert.equal(
    Buffer.from(signingBytes(CONTROL_DOMAINS.REQUEST, vector.request)).toString(
      'hex',
    ),
    vector.requestSigningHex,
  );
  assert.equal(
    Buffer.from(encodeControlFrame(vector.request)).toString('hex'),
    vector.requestFrameHex,
  );
  const reader = new ControlFrameReader();
  reader.push(Buffer.from(vector.requestFrameHex, 'hex'));
  assert.deepEqual(reader.finish(), vector.request);
});
void test('control v2 public family and owner offer signatures verify with WebCrypto and OpenSSL', async () => {
  const vector: Vector = JSON.parse(
    await readFile(
      new URL(
        import.meta.resolve('@gyblos/protocol/vectors/control-v2-mtok.json'),
      ),
      'utf8',
    ),
  );
  const record = parsePublicV2(vector.records[0]!.record);
  assert.equal(record.kind, PUBLIC_RECORD_KINDS.CATALOG);
  const catalog = record as PublicCatalogV2;
  const requestId = '0'.repeat(32);
  const catalogReply = {
    version: CONTROL_VERSION,
    requestId,
    result: { method: CONTROL_METHODS.CATALOG, catalog: vector.records[0] },
  };
  assert.deepEqual(parseControlResponse(catalogReply), catalogReply);
  const offerReply = {
    version: CONTROL_VERSION,
    requestId,
    result: { method: CONTROL_METHODS.OFFER, offer: vector.signedOffer },
  };
  assert.deepEqual(parseControlResponse(offerReply), offerReply);

  assert.equal(await catalogDigestV2(catalog), vector.catalogDigest);
  for (const envelope of vector.records) {
    const parsed = parsePublicV2(envelope.record);
    await verifyPublicV2(envelope, {
      owner: catalog.owner,
      nodeId: catalog.nodeId,
      now: catalog.issuedAt,
      catalog,
    });
    const key = createPublicKey({
      key: {
        kty: 'OKP',
        crv: 'Ed25519',
        x: Buffer.from(vector.nodePublicKeyHex, 'hex').toString('base64url'),
      },
      format: 'jwk',
    });
    assert.equal(
      opensslVerify(
        null,
        signingBytes(PUBLIC_V2_DOMAINS[parsed.kind], parsed),
        key,
        Buffer.from(envelope.signature, 'hex'),
      ),
      true,
    );
  }
  const offer = await verifyOfferV2(vector.signedOffer, {
    ...vector.signedOffer.offer,
    now: catalog.issuedAt,
  });
  assert.equal(
    Buffer.from(signingBytes(CONTROL_DOMAINS.OFFER, offer)).toString('hex'),
    vector.offerSigningHex,
  );
  const owner = createPublicKey({
    key: {
      kty: 'OKP',
      crv: 'Ed25519',
      x: Buffer.from(vector.ownerPublicKeyHex, 'hex').toString('base64url'),
    },
    format: 'jwk',
  });
  assert.equal(
    opensslVerify(
      null,
      Buffer.from(vector.offerSigningHex, 'hex'),
      owner,
      Buffer.from(vector.signedOffer.signature, 'base64'),
    ),
    true,
  );
  assert.equal(
    Buffer.from(vector.signedOffer.signature, 'base64').length,
    CONTROL_LIMITS.signatureBytes,
  );
});
void test('control response parsing rejects offer signatures that are not canonical 64-byte Base64', async () => {
  const vector: Vector = JSON.parse(
    await readFile(
      new URL(
        import.meta.resolve('@gyblos/protocol/vectors/control-v2-mtok.json'),
      ),
      'utf8',
    ),
  );
  const reply = (signature: string) => ({
    version: CONTROL_VERSION,
    requestId: '0'.repeat(32),
    result: {
      method: CONTROL_METHODS.OFFER,
      offer: { ...vector.signedOffer, signature },
    },
  });
  for (const signature of [
    'PRIVATE_SENTINEL!',
    Buffer.alloc(CONTROL_LIMITS.signatureBytes - 1).toString('base64'),
    Buffer.alloc(CONTROL_LIMITS.signatureBytes + 1).toString('base64'),
    vector.signedOffer.signature.replace(/=+$/, ''),
    Buffer.from(vector.signedOffer.signature, 'base64').toString('hex'),
  ])
    assert.throws(() => parseControlResponse(reply(signature)), {
      code: CONTROL_CODES.SIGNATURE,
    });
});
void test('control verification maps Web Crypto key import failures to the typed signature code', async (context) => {
  const vector: Vector = JSON.parse(
    await readFile(
      new URL(
        import.meta.resolve('@gyblos/protocol/vectors/control-v2-mtok.json'),
      ),
      'utf8',
    ),
  );
  const catalog = parsePublicV2(vector.records[0]!.record) as PublicCatalogV2;
  // Some runtimes reject a non-point key at import instead of returning false.
  context.mock.method(crypto.subtle, 'importKey', () =>
    Promise.reject(new DOMException('PRIVATE_SENTINEL', 'DataError')),
  );
  await assert.rejects(
    verifyOfferV2(vector.signedOffer, {
      ...vector.signedOffer.offer,
      now: catalog.issuedAt,
    }),
    { code: CONTROL_CODES.SIGNATURE },
  );
  await assert.rejects(
    verifyPublicV2(vector.records[0], {
      owner: catalog.owner,
      nodeId: catalog.nodeId,
      now: catalog.issuedAt,
    }),
    { code: CONTROL_CODES.SIGNATURE },
  );
});

void test('historical per-token v2 vectors are rejected without reinterpreting their signed prices', async () => {
  const vector: Vector = JSON.parse(
    await readFile(
      new URL(import.meta.resolve('@gyblos/protocol/vectors/control-v2.json')),
      'utf8',
    ),
  );
  assert.throws(() => parsePublicV2(vector.records[0]!.record), {
    code: CONTROL_CODES.INVALID,
  });
  await assert.rejects(controlRequestDigest(vector.request), {
    code: CONTROL_CODES.INVALID,
  });
  await assert.rejects(
    verifyOfferV2(vector.signedOffer, {
      ...vector.signedOffer.offer,
      now: vector.signedOffer.offer.issuedAt,
    }),
    { code: CONTROL_CODES.INVALID },
  );
});

void test('buyer access envelope has stable bytes and preserves v1 terms while the owner signs the access decision', async () => {
  const vector: Vector = JSON.parse(
    await readFile(
      new URL(
        import.meta.resolve('@gyblos/protocol/vectors/control-v2-mtok.json'),
      ),
      'utf8',
    ),
  );
  const query = parseOfferQuery(vector.request);
  const frame = {
    version: CONTROL_ACCESS_VERSION,
    requestId: query.requestId,
    query,
    accessToken: 'synthetic-proof',
  };
  assert.equal(
    createHash('sha256').update(encodeControlFrame(frame)).digest('hex'),
    '2c821bd251b7e65ac718f305b3e96a1b9567b3b6e21356e4d17cd760cfafd9f5',
  );
  const { query: terms } = parseControlExchange(
    frame,
    query.params.buyerNodeId,
  );
  assert.equal(await controlRequestDigest(terms), vector.requestDigest);
  const offer = { ...vector.signedOffer.offer, buyerAccess: true };
  assert.equal(
    await offerDigestV2(offer),
    '6152ff2829dc3f52d21e97a0bf9945f9a7ebdc316608a2d88b2aa1615c0ce830',
  );
  await assert.rejects(
    verifyOfferV2(
      { ...vector.signedOffer, offer },
      { owner: offer.owner, nodeId: offer.nodeId, now: offer.issuedAt },
    ),
    { code: CONTROL_CODES.SIGNATURE },
  );
});

void test('base profile catalog, request and signed offer digests match the extended control vector', async () => {
  const vector: Vector = JSON.parse(
    await readFile(
      new URL(
        import.meta.resolve('@gyblos/protocol/vectors/control-v2-mtok.json'),
      ),
      'utf8',
    ),
  );
  const catalog = parsePublicV2(vector.records[0]!.record);
  assert.equal(catalog.kind, PUBLIC_RECORD_KINDS.CATALOG);
  catalog.models[0]!.profiles = ['future-v2', EXECUTION_PROFILES.BASE];
  const catalogDigest = await catalogDigestV2(catalog);
  assert.equal(
    catalogDigest,
    '3596906cb45d022f74888f66e4f9fdb82ec3f60e65decb13f164d27e8cb8aa07',
  );
  const request = parseOfferQuery(vector.request);
  const profile = EXECUTION_PROFILES.BASE;
  const requestDigest = await controlRequestDigest({
    ...request,
    params: { ...request.params, profile, catalogDigest },
  });
  assert.equal(
    requestDigest,
    'f9f3da2f04760b53f57f1c1b534715e473dd9dc2dcce9696f4e78aaff0bd4d06',
  );
  const digest = await offerDigestV2({
    ...vector.signedOffer.offer,
    profile,
    catalogDigest,
    requestDigest,
  });
  assert.equal(
    digest,
    '1800371f05a3d7b0dfa5599c5e84fc26374c06efbea5d1490761709b50dccff2',
  );
});
