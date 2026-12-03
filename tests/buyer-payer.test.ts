import assert from 'node:assert/strict';
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runBuyerSidecar } from '@gyblos/buyer/desktop-service';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { createSessionPreflight } from '@gyblos/buyer/session-requirements';
import { buyerApiKeyPathsIn, DEVNET, DEVNET_USDC } from '@gyblos/config';
import { batchSessionPathsIn } from '@gyblos/config/home-payments';
import { openBuyerApiKeys } from '@gyblos/node/buyer-api-key-storage';
import { PaidBuyerError } from '@gyblos/node/buyer-paid-error';
import {
  bindBuyerPayer,
  keylessBuyerRole,
  memoryBuyerPayer,
  readBuyerKeyFile,
  removeBuyerKeyFile,
} from '@gyblos/node/buyer-payer';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { loadRole, setupRole } from '@gyblos/node/roles';
import { BUYER_SIDECAR } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { batchOfferFixture } from './support/batch-iroh-offer';
import { sessionRig } from './support/batch-session';
import { inHome, setupBuyer } from './support/buyer-home';

async function buyerHome(context: { after(fn: () => Promise<void>): void }) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-buyer-payer-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const home = join(directory, 'home');
  const address = await setupBuyer(home, DEVNET_USDC);
  const keyFile = join(home, 'buyer', 'buyer.json');
  const key = JSON.parse(await readFile(keyFile, 'utf8')) as number[];
  return { environment: { GYBLOS_HOME: home }, address, keyFile, key };
}
function locked(error: unknown) {
  return (
    error instanceof PaidBuyerError &&
    error.code === PAID_BUYER_CODES.PAYER_LOCKED
  );
}

void test('the in-memory payer stays locked until it receives the key the role names', async (context) => {
  const own = await buyerHome(context);
  const other = await buyerHome(context);
  const payer = memoryBuyerPayer(own.environment);
  await assert.rejects(payer.payer(), locked);
  await payer.accept(other.key);
  await payer.accept([1, 2, 3]);
  await payer.accept('not a key');
  await assert.rejects(payer.payer(), locked);
  await payer.accept(own.key);
  assert.equal((await payer.payer()).address, own.address);
});

void test('the payer is rebound only after the plaintext key leaves the buyer home', async (context) => {
  const own = await buyerHome(context);
  const other = await buyerHome(context);
  await assert.rejects(bindBuyerPayer(own.environment, other.address));
  await assert.rejects(removeBuyerKeyFile(own.environment, other.address));
  assert.equal((await readBuyerKeyFile(own.environment))?.address, own.address);
  await removeBuyerKeyFile(own.environment, own.address);
  await assert.rejects(access(own.keyFile), { code: 'ENOENT' });
  assert.equal(await readBuyerKeyFile(own.environment), null);
  await assert.rejects(bindBuyerPayer(own.environment, 'not-an-address'));
  await bindBuyerPayer(own.environment, other.address);
  await bindBuyerPayer(own.environment, other.address);
  const role = await loadRole(P2P_ROLES.BUYER, own.environment);
  assert.equal(role.role === P2P_ROLES.BUYER && role.buyer, other.address);
});

async function keylessHome(context: { after(fn: () => Promise<void>): void }) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-keyless-ledger-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const home = join(directory, 'home');
  const role = await inHome(home, () =>
    keylessBuyerRole({ GYBLOS_HOME: home }, () =>
      setupRole({ role: P2P_ROLES.BUYER, mint: DEVNET_USDC }),
    )(),
  );
  assert.equal(role.role, P2P_ROLES.BUYER);
  const environment = { GYBLOS_HOME: home };
  const keys = await openBuyerApiKeys(environment, {
    network: DEVNET,
    mint: DEVNET_USDC,
    payer: role.role === P2P_ROLES.BUYER ? role.buyer : '',
  });
  const created = await keys.create('Synthetic tool', '1000');
  await keys.close();
  return { environment, secret: created.secret };
}
async function ledger(environment: { GYBLOS_HOME: string }) {
  return JSON.parse(
    await readFile(buyerApiKeyPathsIn(environment).state, 'utf8'),
  ) as {
    scope: { payer: string };
    keys: { spentAtomic: string; settledAtomic: string; revoked: boolean }[];
  };
}

void test('an API key made before the first unlock keeps working after the binding, and the unlocked key pays', async (context) => {
  const { environment, secret } = await keylessHome(context);
  const wallet = await buyerHome(context);
  await bindBuyerPayer(environment, wallet.address);
  const role = await loadRole(P2P_ROLES.BUYER, environment);
  assert.equal(role.role === P2P_ROLES.BUYER && role.buyer, wallet.address);
  assert.equal((await ledger(environment)).scope.payer, wallet.address);
  const keys = await openBuyerApiKeys(environment, {
    network: DEVNET,
    mint: DEVNET_USDC,
    payer: wallet.address,
  });
  assert.ok(keys.authenticate(secret));
  await keys.close();
  const payer = memoryBuyerPayer(environment);
  await payer.accept(wallet.key);
  const signer = await payer.payer();
  assert.equal(signer.address, wallet.address);
  const rig = await sessionRig({ payer: signer });
  context.after(async () => {
    await rig.dispose();
    await rm(rig.root, { recursive: true, force: true });
  });
  await rig.open();
  await rig.serve(1, '100');
  assert.equal(rig.terms.buyer, wallet.address);
  assert.deepEqual(rig.calls, ['deposit']);
});

void test('an API key ledger with spend keeps the payer it was issued for', async (context) => {
  const { environment } = await keylessHome(context);
  const before = await loadRole(P2P_ROLES.BUYER, environment);
  const spent = await ledger(environment);
  spent.keys[0] = { ...spent.keys[0]!, spentAtomic: '1', settledAtomic: '1' };
  await writeFile(buyerApiKeyPathsIn(environment).state, JSON.stringify(spent));
  const wallet = await buyerHome(context);
  await assert.rejects(bindBuyerPayer(environment, wallet.address));
  const retired = await ledger(environment);
  retired.keys[0] = { ...retired.keys[0]!, revoked: true };
  await writeFile(
    buyerApiKeyPathsIn(environment).state,
    JSON.stringify(retired),
  );
  await assert.rejects(bindBuyerPayer(environment, wallet.address));
  assert.deepEqual(await loadRole(P2P_ROLES.BUYER, environment), before);
});

void test('an open channel keeps the payer that funded it', async (t) => {
  const rig = await sessionRig();
  t.after(async () => {
    await rig.dispose();
    await rm(rig.root, { recursive: true, force: true });
  });
  await rig.open();
  const environment = { GYBLOS_HOME: rig.root };
  const own = await setupBuyer(rig.root, DEVNET_USDC);
  const other = await buyerHome(t);
  await removeBuyerKeyFile(environment, own);
  await assert.rejects(bindBuyerPayer(environment, other.address));
  const role = await loadRole(P2P_ROLES.BUYER, environment);
  assert.equal(role.role === P2P_ROLES.BUYER && role.buyer, own);
});

void test('a new desktop buyer role keeps no key file, but an existing key file stays', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-keyless-buyer-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const fresh = join(directory, 'fresh');
  const role = await inHome(fresh, () =>
    keylessBuyerRole({ GYBLOS_HOME: fresh }, () =>
      setupRole({ role: P2P_ROLES.BUYER, mint: DEVNET_USDC }),
    )(),
  );
  assert.equal(role.role, P2P_ROLES.BUYER);
  await assert.rejects(access(join(fresh, 'buyer', 'buyer.json')), {
    code: 'ENOENT',
  });
  const existing = await buyerHome(context);
  await inHome(existing.environment.GYBLOS_HOME, () =>
    keylessBuyerRole(existing.environment, () =>
      setupRole({ role: P2P_ROLES.BUYER, mint: DEVNET_USDC }),
    )(),
  );
  assert.deepEqual(
    JSON.parse(await readFile(existing.keyFile, 'utf8')),
    existing.key,
  );
  const interrupted = await buyerHome(context);
  await removeBuyerKeyFile(interrupted.environment, interrupted.address);
  const resumed = await inHome(interrupted.environment.GYBLOS_HOME, () =>
    keylessBuyerRole(interrupted.environment, () =>
      setupRole({ role: P2P_ROLES.BUYER, mint: DEVNET_USDC }),
    )(),
  );
  assert.equal(
    resumed.role === P2P_ROLES.BUYER && resumed.buyer,
    interrupted.address,
  );
});

void test('a ledger already moved to the new payer completes an interrupted binding', async (context) => {
  const { environment } = await keylessHome(context);
  const wallet = await buyerHome(context);
  const moved = await ledger(environment);
  moved.scope = { ...moved.scope, payer: wallet.address };
  await writeFile(buyerApiKeyPathsIn(environment).state, JSON.stringify(moved));
  await bindBuyerPayer(environment, wallet.address);
  const role = await loadRole(P2P_ROLES.BUYER, environment);
  assert.equal(role.role === P2P_ROLES.BUYER && role.buyer, wallet.address);
});

void test('payment state the buyer cannot read keeps the current payer', async (context) => {
  const own = await buyerHome(context);
  const other = await buyerHome(context);
  await removeBuyerKeyFile(own.environment, own.address);
  const paths = batchSessionPathsIn(own.environment, P2P_ROLES.BUYER);
  await mkdir(paths.directory, { recursive: true, mode: 0o700 });
  await writeFile(paths.state, '{"synthetic":"unreadable"}');
  await assert.rejects(bindBuyerPayer(own.environment, other.address));
  const role = await loadRole(P2P_ROLES.BUYER, own.environment);
  assert.equal(role.role === P2P_ROLES.BUYER && role.buyer, own.address);
});

void test('the buyer sidecar passes a delivered key only to its payer port', async () => {
  const delivered: unknown[] = [];
  let receive = (_event: { data: unknown }) => {};
  let started!: () => void;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  const sidecar = runBuyerSidecar(
    {
      on: (_event, listener) => {
        receive = listener;
      },
      postMessage: () => started(),
    },
    async () => ({ url: 'http://127.0.0.1:8090', close: async () => {} }),
    async () => 'synthetic-bearer',
    () => {},
    async (key) => {
      delivered.push(key);
    },
  );
  await running;
  receive({ data: { kind: BUYER_SIDECAR.PAYER, key: [7, 8] } });
  receive({ data: { kind: BUYER_SIDECAR.PAYER } });
  receive({ data: BUYER_SIDECAR.STOP });
  await sidecar;
  assert.deepEqual(delivered, [[7, 8]]);
});

void test('a locked payer refuses a paid request before quote checks, as never sent', async (t) => {
  const rig = await sessionRig();
  t.after(() => rig.dispose());
  const fixture = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const quote = await fixture.quote(1);
  let loads = 0;
  const preflight = createSessionPreflight(
    async () => {
      loads++;
      throw new Error('must not load');
    },
    {
      depositAtomic: '1000000',
      lifetimeMs: 3600000,
      withdrawDelaySeconds: 900,
    },
    () => quote.offer.buyerNodeId,
    async () => {
      throw new PaidBuyerError(PAID_BUYER_CODES.PAYER_LOCKED);
    },
  );
  const error: unknown = await preflight(
    quote,
    fixture.input,
    new AbortController().signal,
  ).then(
    () => undefined,
    (reason: unknown) => reason,
  );
  assert.ok(locked(error));
  assert.equal(loads, 0);
  const view = classifyPaidError(error);
  assert.equal(view?.code, PAID_BUYER_CODES.PAYER_LOCKED);
  assert.equal(view?.neverSent, true);
});
