import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createKeyPairSignerFromBytes } from '@solana/kit';

import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { CONFIG_ASSET_LABELS } from '@gyblos/config/constants';
import { loadPromoRedemptions } from '@gyblos/node/promo-redemptions';
import { P2P_ROLES } from '@gyblos/protocol/constants';

export async function sellerHome() {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-promo-batches-'));
  const home = join(root, 'home');
  const seller = join(home, 'seller');
  await mkdir(seller, { recursive: true, mode: 0o700 });
  await chmod(home, 0o700);
  await chmod(seller, 0o700);
  const keys = generateKeyPairSync('ed25519');
  const jwk = keys.privateKey.export({ format: 'jwk' });
  assert.ok(jwk.d && jwk.x);
  const bytes = Uint8Array.from([
    ...Buffer.from(jwk.d, 'base64url'),
    ...Buffer.from(jwk.x, 'base64url'),
  ]);
  const signer = await createKeyPairSignerFromBytes(bytes);
  await writeFile(
    join(seller, ROLE_FILES.nodeKey),
    JSON.stringify(Array(32).fill(7)),
    {
      mode: 0o600,
    },
  );
  await writeFile(join(seller, 'owner.json'), JSON.stringify([...bytes]), {
    mode: 0o600,
  });
  await writeFile(
    join(seller, ROLE_FILES.roleConfig),
    JSON.stringify({
      schemaVersion: 1,
      role: 'seller',
      rpcUrl: 'https://example.invalid',
      mint: '11111111111111111111111111111112',
      assetLabel: CONFIG_ASSET_LABELS.TEST_TOKEN,
      nodeId: '01'.repeat(32),
      owner: signer.address,
    }),
  );
  const environment = { GYBLOS_HOME: home };
  return { root, environment, owner: signer.address };
}

export async function writeRedemptions(
  environment: { GYBLOS_HOME: string },
  nonce: string,
) {
  const seller = rolePathIn(environment, P2P_ROLES.SELLER, '');
  const ledger = await loadPromoRedemptions(environment);
  const buyer = 'b'.repeat(64);
  assert.equal(ledger.redeem(nonce, buyer), true);
  const file = join(seller, ROLE_FILES.sellerPromoRedemptions);
  for (let attempt = 0; attempt < 40; attempt++) {
    let stored: unknown;
    try {
      stored = JSON.parse(await readFile(file, 'utf8'));
    } catch {
      stored = undefined;
    }
    if (stored !== null && typeof stored === 'object') {
      const held = new Map(Object.entries(stored)).get(nonce);
      if (held === buyer) return buyer;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('redemption file never received the nonce');
}
