import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';

import { buyerProfile } from '@gyblos/buyer/profile-session';
import { BUYER_AUTH_KEYS } from '@gyblos/config/buyer-auth';
import type { HomeEnvironment } from '@gyblos/config/home';
import { loadRole } from '@gyblos/node/roles';
import {
  BUYER_AUTH_LIMITS,
  BUYER_AUTH_STATUS,
  issueBuyerAccess,
  parseBuyerAuthKey,
} from '@gyblos/protocol/buyer-auth';
import { P2P_ROLES } from '@gyblos/protocol/constants';

const kid = 'local-acceptance';
const REFRESH_TOKEN_BYTES = 32;

export function trustAcceptanceIssuer(publicKey: string) {
  const key = parseBuyerAuthKey({ kid, publicKey });
  Object.defineProperty(BUYER_AUTH_KEYS, 0, { value: key, configurable: true });
}

export function acceptanceIssuer() {
  const pair = generateKeyPairSync('ed25519');
  const { x } = pair.publicKey.export({ format: 'jwk' });
  if (!x) throw new Error('Missing synthetic issuer key.');
  const publicKey = Buffer.from(x, 'base64url').toString('hex');
  const keys = [{ kid, publicKey }];
  async function issue(nodeId: string, now: number) {
    return issueBuyerAccess(kid, nodeId, now, async (bytes) =>
      sign(null, bytes, pair.privateKey),
    );
  }
  async function login(environment: HomeEnvironment, now = Date.now()) {
    const { nodeId } = await loadRole(P2P_ROLES.BUYER, environment);
    const proof = await issue(nodeId, now);
    const profile = buyerProfile(environment, nodeId, keys, () => now);
    await profile.login(
      {
        ...proof,
        status: BUYER_AUTH_STATUS.AUTHORIZED,
        accountId: '42',
        refreshToken: randomBytes(REFRESH_TOKEN_BYTES).toString('hex'),
        refreshExpiresAt: now + BUYER_AUTH_LIMITS.refreshMs,
      },
      true,
    );
  }
  return { issue, login, publicKey, keys };
}

export async function signInAcceptanceBuyer() {
  const issuer = acceptanceIssuer();
  trustAcceptanceIssuer(issuer.publicKey);
  await issuer.login(process.env);
}
