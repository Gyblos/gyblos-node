import test from 'node:test';

import { FREE_CREDIT_CODES } from '@gyblos/protocol/constants';
import {
  signFreeCreditClaim,
  verifyFreeCreditClaim,
} from '@gyblos/protocol/free-credit';

import {
  buyer,
  expectCode,
  grantKey,
} from './support/free-credit-protocol-keys';

void test('a token whose payload bytes are not UTF-8 is refused as invalid before any signature check', async () => {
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
  const [prefix, body, signature] = token.split('.');
  const bytes = Buffer.from(String(body), 'base64');
  bytes[bytes.indexOf('accountId')] = 0xff;
  const forged = [prefix, bytes.toString('base64'), signature].join('.');
  await expectCode(
    verifyFreeCreditClaim(forged, grantKey.address),
    FREE_CREDIT_CODES.INVALID,
  );
});

void test('a token whose payload starts with a byte order mark is refused as invalid', async () => {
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
  const [prefix, body, signature] = token.split('.');
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  const bytes = Buffer.concat([bom, Buffer.from(String(body), 'base64')]);
  const forged = [prefix, bytes.toString('base64'), signature].join('.');
  await expectCode(
    verifyFreeCreditClaim(forged, grantKey.address),
    FREE_CREDIT_CODES.INVALID,
  );
});
