import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { PUBLIC_V2_DOMAINS, SELLER_POLICY } from '@gyblos/protocol/constants';
import { parsePublicV2 } from '@gyblos/protocol/public-v2';
import {
  sellerPolicyProof,
  verifiedSellerPolicy,
  type SellerPolicy,
} from '@gyblos/protocol/seller-policy';
import { signingBytes } from '@gyblos/protocol/signing';

interface PolicyVector {
  catalog: { record: unknown; signature: string };
  policy: SellerPolicy;
  signingBytesHex: string;
  signatureHex: string;
}

void test('the seller policy declaration verifies against an independent fixed public vector', async () => {
  const vector: PolicyVector = JSON.parse(
    await readFile(
      new URL(
        import.meta.resolve('@gyblos/protocol/vectors/seller-policy-v1.json'),
      ),
      'utf8',
    ),
  );
  const record = parsePublicV2(vector.catalog.record);
  const catalog = { record, signature: vector.catalog.signature };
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
      Buffer.from(catalog.signature, 'hex'),
    ),
  );
  const bytes = Buffer.from(vector.signingBytesHex, 'hex');
  assert.ok(
    verify(null, bytes, publicKey, Buffer.from(vector.signatureHex, 'hex')),
  );
  assert.deepEqual(
    bytes,
    Buffer.from(
      signingBytes(SELLER_POLICY.domain, {
        policy: vector.policy,
        catalogSignature: catalog.signature,
      }),
    ),
  );
  const header = vector.signatureHex + ':' + JSON.stringify(vector.policy);
  assert.equal(
    await sellerPolicyProof(catalog, vector.policy, async (signed) => {
      assert.deepEqual(Buffer.from(signed), bytes);
      return Buffer.from(vector.signatureHex, 'hex');
    }),
    header,
  );
  assert.deepEqual(await verifiedSellerPolicy(catalog, header), vector.policy);
});
