import assert from 'node:assert/strict';
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { getAddressEncoder } from '@solana/kit';

import { DEVNET } from '@gyblos/config';
import { homeLayout, ROLE_FILES } from '@gyblos/config/home';
import { IDENTITY_LOOKUP_KINDS } from '@gyblos/core/identity-policy';
import { DEVNET_IDENTITY_REGISTRY } from '@gyblos/identity/registry';
import { identityResolutionScope } from '@gyblos/identity/resolution';
import { IDENTITY_STATE } from '@gyblos/node/constants';
import { openBuyerIdentityState } from '@gyblos/node/identity-state';
import { openBuyerIdentityVerifier } from '@gyblos/node/identity-verifier';
import { canonicalJson } from '@gyblos/protocol';

import { discoveryHome } from './support/buyer-discovery';
import { addClaimant, type SyntheticChain } from './support/identity-accounts';
import { fixedSigner } from './support/identity-fixture';
import { startFakeRpc } from './support/identity-rpc-fake';

const OWNER = '11111111111111111111111111111111';
const SCOPE = { network: DEVNET, program: OWNER, collection: OWNER };
const id = (n: number) => n.toString(16).padStart(64, '0');
const bound = (
  n: number,
  scope: ReturnType<typeof identityResolutionScope> = SCOPE,
) => ({
  nodeId: id(n),
  owner: OWNER,
  lookup: {
    kind: IDENTITY_LOOKUP_KINDS.BOUND,
    scope,
    nodeId: id(n),
    binding: { nodeId: id(n), owner: OWNER, asset: OWNER, sequence: 1n },
  },
});
async function temporaryHome(t: TestContext) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'gyb-identity-kept-')),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return { GYBLOS_HOME: root };
}

void test('a kept lookup is not admitted when its durable row is gone under the lock', async (t) => {
  const environment = await temporaryHome(t);
  const store = await openBuyerIdentityState(environment, SCOPE);
  assert.equal(await store.evaluateKept(bound(1)), undefined);
  assert.equal((await store.evaluate(bound(1))).ok, true);
  assert.equal((await store.evaluateKept(bound(1)))?.ok, true);
});

void test('a kept lookup queued behind an evicting evaluation is not admitted', async (t) => {
  const environment = await temporaryHome(t);
  const file = join(
    homeLayout(environment).roles.buyer,
    ROLE_FILES.identityState,
  );
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(
    file,
    canonicalJson({
      schemaVersion: IDENTITY_STATE.schemaVersion,
      scope: SCOPE,
      rows: [
        {
          binding: { nodeId: id(1), owner: OWNER, asset: OWNER, sequence: '1' },
          revoked: false,
        },
        ...Array.from({ length: IDENTITY_STATE.maxRows - 2 }, (_, n) => ({
          binding: {
            nodeId: id(100_000 + n),
            owner: OWNER,
            asset: OWNER,
            sequence: '1',
          },
          revoked: true,
        })),
      ],
    }),
    { mode: 0o600 },
  );
  const store = await openBuyerIdentityState(environment, SCOPE, {
    configuredNodeIds: [id(5000)],
  });
  const evicting = store.evaluate(bound(200_000));
  const kept = store.evaluateKept(bound(1));
  assert.equal((await evicting).ok, true);
  assert.equal(await kept, undefined);
});

void test('a kept binding whose row another process evicted is read again before it is admitted', async (t) => {
  const home = await discoveryHome();
  const node = await fixedSigner(61);
  const owner = (await fixedSigner(62)).address;
  const chain: SyntheticChain = new Map();
  await addClaimant(chain, {
    node,
    owner,
    asset: (await fixedSigner(63)).address,
    sequence: 1n,
  });
  const rpc = await startFakeRpc(chain);
  t.after(async () => {
    await rpc.close();
    await home.close();
  });
  const environment = { GYBLOS_HOME: await realpath(home.directory) };
  const subject = {
    nodeId: Buffer.from(getAddressEncoder().encode(node.address)).toString(
      'hex',
    ),
    owner,
  };
  const policy = { configuredNodeIds: [id(5000)] };
  const verifier = await openBuyerIdentityVerifier(
    environment,
    rpc.rpc,
    policy,
  );
  assert.equal((await verifier.verify(subject)).ok, true);
  const file = join(
    homeLayout(environment).roles.buyer,
    ROLE_FILES.identityState,
  );
  const stored = JSON.parse(await readFile(file, 'utf8')) as {
    rows: unknown[];
  };
  await writeFile(
    file,
    canonicalJson({
      ...stored,
      rows: [
        ...stored.rows,
        ...Array.from({ length: IDENTITY_STATE.maxRows - 2 }, (_, n) => ({
          binding: { nodeId: id(n), owner: OWNER, asset: OWNER, sequence: '1' },
          revoked: true,
        })),
      ],
    }),
    { mode: 0o600 },
  );
  const scope = identityResolutionScope(DEVNET_IDENTITY_REGISTRY);
  const other = await openBuyerIdentityState(environment, scope, policy);
  assert.equal((await other.evaluate(bound(4000, scope))).ok, true);
  const reads = rpc.state.calls.length;
  assert.equal((await verifier.verify(subject)).ok, true);
  assert.ok(rpc.state.calls.length > reads);
});
