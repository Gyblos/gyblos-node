import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import test from 'node:test';

import { PUBLIC_V2_DOMAINS, SELLER_HTTPS } from '@gyblos/protocol/constants';
import {
  sellerHttpsProof,
  verifiedSellerHttpsOrigin,
} from '@gyblos/protocol/https-route';
import { parsePublicV2 } from '@gyblos/protocol/public-v2';
import { PublicRecordError } from '@gyblos/protocol/public-validation';
import { signingBytes } from '@gyblos/protocol/signing';
import vector from '@gyblos/protocol/vectors/seller-https-v1.json' with { type: 'json' };

import { indexNode } from './support/discovery-index-fixture';

void test('a seller HTTPS route signs an independent fixed vector tied to the v2 presence', async () => {
  const record = parsePublicV2(vector.presence.record);
  const presence = { record, signature: vector.presence.signature };
  const publicKey = createPublicKey({
    format: 'jwk',
    key: {
      kty: 'OKP',
      crv: 'Ed25519',
      x: Buffer.from(record.nodeId, 'hex').toString('base64url'),
    },
  });
  assert.ok(
    verify(
      null,
      signingBytes(PUBLIC_V2_DOMAINS[record.kind], record),
      publicKey,
      Buffer.from(presence.signature, 'hex'),
    ),
  );
  const bytes = Buffer.from(vector.signingBytesHex, 'hex');
  assert.ok(
    verify(null, bytes, publicKey, Buffer.from(vector.signatureHex, 'hex')),
  );
  assert.deepEqual(
    bytes,
    Buffer.from(
      signingBytes(SELLER_HTTPS.domain, {
        origin: vector.origin,
        presenceSignature: presence.signature,
      }),
    ),
  );
  const header = vector.origin + ':' + vector.signatureHex;
  assert.equal(
    await sellerHttpsProof(presence, vector.origin, async (signed) => {
      assert.deepEqual(Buffer.from(signed), bytes);
      return Buffer.from(vector.signatureHex, 'hex');
    }),
    header,
  );
  assert.equal(
    await verifiedSellerHttpsOrigin(presence, header),
    vector.origin,
  );
});

void test('a route is optional, presence-only and never signs an invalid origin', async () => {
  const node = indexNode();
  const catalog = node.catalog(1);
  const presence = await node.presence(2, catalog);
  const noSign = async () => assert.fail('must not sign');
  assert.equal(await sellerHttpsProof(presence, undefined, noSign), undefined);
  assert.equal(
    await sellerHttpsProof(catalog, vector.origin, noSign),
    undefined,
  );
  await assert.rejects(
    sellerHttpsProof(presence, vector.origin + '/', noSign),
    PublicRecordError,
  );
  const proof = await sellerHttpsProof(presence, vector.origin, node.signer);
  assert.ok(proof);
  assert.equal(await verifiedSellerHttpsOrigin(presence, proof), vector.origin);
  assert.equal(await verifiedSellerHttpsOrigin(catalog, proof), null);
  for (const value of [
    undefined,
    null,
    1,
    {},
    '',
    proof.toUpperCase(),
    proof.slice(1),
    proof.slice(0, -1),
    proof + 'a',
    proof + ', ' + proof,
    proof.replace('https:', 'http:'),
    proof.replace('infer', 'other'),
    'x'.repeat(512),
  ])
    assert.equal(await verifiedSellerHttpsOrigin(presence, value), null);
});

void test('dual availability is signed and cannot be added to or stripped from a route', async () => {
  const { presence: signed, signingBytesHex, signatureHex } = vector.dual;
  const record = parsePublicV2(signed.record);
  const presence = { record, signature: signed.signature };
  const key = createPublicKey({
    format: 'jwk',
    key: {
      kty: 'OKP',
      crv: 'Ed25519',
      x: Buffer.from(record.nodeId, 'hex').toString('base64url'),
    },
  });
  assert.ok(
    verify(
      null,
      signingBytes(PUBLIC_V2_DOMAINS[record.kind], record),
      key,
      Buffer.from(signed.signature, 'hex'),
    ),
  );
  const header = 'both:' + vector.origin + ':' + signatureHex;
  assert.equal(
    await sellerHttpsProof(
      presence,
      vector.origin,
      async (bytes) => {
        assert.equal(Buffer.from(bytes).toString('hex'), signingBytesHex);
        return Buffer.from(signatureHex, 'hex');
      },
      true,
    ),
    header,
  );
  assert.equal(
    await verifiedSellerHttpsOrigin(presence, header),
    vector.origin,
  );
  assert.equal(
    await verifiedSellerHttpsOrigin(presence, header.slice(5)),
    null,
  );
  const single = {
    record: parsePublicV2(vector.presence.record),
    signature: vector.presence.signature,
  };
  const added = 'both:' + vector.origin + ':' + vector.signatureHex;
  assert.equal(await verifiedSellerHttpsOrigin(single, added), null);
});
