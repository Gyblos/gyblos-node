import { BUYER_AUTH_STATUS } from '@gyblos/protocol/buyer-auth';
import vector from '@gyblos/protocol/vectors/buyer-auth-v1.json' with { type: 'json' };

export const token = [
  Buffer.from(JSON.stringify(vector.header)).toString('base64url'),
  Buffer.from(JSON.stringify(vector.claims)).toString('base64url'),
  vector.signature,
].join('.');

export const session = {
  status: BUYER_AUTH_STATUS.AUTHORIZED,
  accountId: '42',
  refreshToken: 'ab'.repeat(32),
  accessToken: token,
  expiresAt: vector.now + 300000,
  refreshExpiresAt: vector.now + 2592000000,
};

export const eligibleCredit = {
  status: 'eligible',
  valueUsdMicros: 10000000,
  grantTtlDays: 30,
};
export const grantedCredit = {
  status: 'granted',
  valueUsdMicros: 9000000,
  expiresAt: vector.now + 86400000,
  grant: 'hidden-canary',
};
export const deviceCode = {
  deviceToken: 'cd'.repeat(32),
  verificationUri: 'https://github.com/login/device',
  userCode: 'DEMO-1234',
  interval: 5,
  expiresIn: 900,
};
