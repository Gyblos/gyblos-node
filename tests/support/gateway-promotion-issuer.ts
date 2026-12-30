import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import type { TestContext } from 'node:test';

import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { parseCreditConfig } from '@gyblos/free-credits/config';
import { PUBLIC_CLAIMS } from '@gyblos/free-credits/constants';
import worker from '@gyblos/free-credits/worker';
import {
  bytesHex,
  publicAddressBytes,
  publicAddressFromHex,
} from '@gyblos/protocol/public-validation';
import type { Signer } from '@gyblos/protocol/signing';

import { buyer, config, fixture, limiter } from './free-credits-fixture';

function generated() {
  const pair = generateKeyPairSync('ed25519');
  const node = Buffer.from(
    pair.publicKey.export({ format: 'jwk' }).x!,
    'base64url',
  ).toString('hex');
  const signer: Signer = async (bytes) =>
    new Uint8Array(sign(null, bytes, pair.privateKey));
  const signingKey = pair.privateKey
    .export({ format: 'der', type: 'pkcs8' })
    .toString('base64');
  return { signer, address: publicAddressFromHex(node), signingKey };
}

export function promotionIssuer(
  t: TestContext,
  buyers = [buyer.address],
  now = Date.now(),
) {
  const issuer = generated();
  const grant = generated();
  const vars = {
    CREDIT_AUTH_PUBLIC_KEY: config().authPublicKey,
    CREDIT_GATEWAY_PUBLIC_KEY: issuer.address,
    CREDIT_GATEWAY_BUYERS: buyers.join(','),
    CREDIT_GRANT_PUBLIC_KEY: grant.address,
    CREDIT_CLAIM_ACCESS: PUBLIC_CLAIMS,
    CREDIT_DESIGNATED_SELLERS: WELCOME_NODES.map(({ node }) =>
      publicAddressFromHex(node),
    ).join(','),
  };
  const terms = parseCreditConfig(vars);
  assert.ok(terms);
  const credit = fixture({ config: terms, signer: grant.signer });
  t.after(() => credit.sqlite.raw.close());
  credit.clock.now = now;
  const bindings = {
    ...vars,
    CREDITS_DB: credit.sqlite,
    CREDITS_IP_LIMITER: limiter(true),
    CREDITS_GRANT_LIMITER: limiter(true),
    CREDIT_GRANT_PRIVATE_KEY: grant.signingKey,
  };
  return {
    issuer,
    buyer,
    buyerNode: bytesHex(publicAddressBytes(buyer.address)),
    credit,
    signingKey: issuer.signingKey,
    grantPublicKey: grant.address,
    fetch: (request: Request) => worker.fetch(request, bindings),
  };
}
