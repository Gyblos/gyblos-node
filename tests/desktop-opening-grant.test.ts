import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { desktopOpeningPaths } from '@gyblos/config/home-desktop';
import { OPENING_STATES } from '@gyblos/node/constants';
import {
  desktopOpening,
  grantMatchesRequest,
  type OpeningGrant,
} from '@gyblos/node/desktop-opening';

const grant: OpeningGrant = {
  previousChannelId: '1'.repeat(32),
  sellerNodeId: 'ab'.repeat(32),
  owner: 'So11111111111111111111111111111111111111112',
  depositAtomic: '1000000',
  lifetimeMs: 3600000,
  perResponseMax: '50000',
  questionDigest: 'cd'.repeat(32),
};

async function tempHome() {
  const directory = await mkdtemp(join(tmpdir(), 'gyb-opening-grant-'));
  return { environment: { GYBLOS_HOME: directory }, directory };
}

void test('an armed grant persists its binding and moves armed to opening to used exactly once', async (t) => {
  const { environment, directory } = await tempHome();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const opening = desktopOpening(environment);
  const id = randomUUID();
  await opening.arm(id, grant);
  assert.equal(await opening.armed(id), true);
  assert.deepEqual((await opening.view(id))?.grant, grant);
  assert.deepEqual((await opening.inspect())?.grant, grant);
  assert.equal(await opening.begin(id), true);
  assert.equal(await opening.armed(id), false);
  assert.equal((await opening.view(id))?.state, OPENING_STATES.OPENING);
  assert.deepEqual((await opening.view(id))?.grant, grant);
  assert.equal(await opening.begin(id), true);
  assert.equal(await opening.begin(randomUUID()), false);
  const channelId = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  await opening.consume(id, {
    channelId,
    sellerNodeId: grant.sellerNodeId,
    requestId: 'ef'.repeat(16),
    baseAtomic: '0',
    previousChannelId: grant.previousChannelId,
  });
  const view = await opening.inspect();
  assert.equal(view?.state, OPENING_STATES.USED);
  assert.equal(view?.channelId, channelId);
  assert.equal(view?.previousChannelId, grant.previousChannelId);
  assert.equal(view?.grant, undefined);
  assert.deepEqual(await opening.reference(id), {
    channelId,
    sellerNodeId: grant.sellerNodeId,
    requestId: 'ef'.repeat(16),
    baseAtomic: '0',
    previousChannelId: grant.previousChannelId,
  });
  assert.equal(await opening.armed(id), false);
  await assert.rejects(opening.consume(id));
  assert.equal(await opening.begin(id), false);
});

void test('a grant without a payload keeps the legacy armed flow', async (t) => {
  const { environment, directory } = await tempHome();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const opening = desktopOpening(environment);
  const id = randomUUID();
  await opening.arm(id);
  assert.equal((await opening.inspect())?.grant, undefined);
  assert.equal(await opening.armed(id), true);
  await opening.consume(id);
  assert.equal((await opening.inspect())?.state, OPENING_STATES.USED);
  assert.equal((await opening.inspect())?.channelId, undefined);
  await assert.rejects(opening.whileArmed(id, async () => assert.fail()));
});

void test('arming rejects malformed grants and retire/declined keep their transitions', async (t) => {
  const { environment, directory } = await tempHome();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const opening = desktopOpening(environment);
  const id = randomUUID();
  await assert.rejects(opening.arm(id, { ...grant, depositAtomic: '0' }));
  await assert.rejects(opening.arm(id, { ...grant, depositAtomic: '1000001' }));
  await assert.rejects(
    opening.arm(id, { ...grant, questionDigest: 'not-hex' }),
  );
  assert.equal(await opening.armed(id), false);
  await opening.arm(id, grant);
  await opening.begin(id);
  assert.equal(await opening.declined(id), true);
  assert.equal((await opening.inspect())?.state, OPENING_STATES.RETIRED);
  assert.equal(await opening.retire(id), true);
  const other = randomUUID();
  await opening.arm(other, grant);
  assert.equal(await opening.retire(other), true);
  assert.equal((await opening.view(other))?.state, OPENING_STATES.RETIRED);
  assert.equal(await opening.view(randomUUID()), undefined);
});

void test('arming another grant keeps an earlier granted opening in flight', async (t) => {
  const { environment, directory } = await tempHome();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const opening = desktopOpening(environment);
  const first = randomUUID();
  await opening.arm(first, grant);
  assert.equal(await opening.begin(first), true);
  assert.equal(await opening.arm(randomUUID(), grant), false);
  assert.equal((await opening.view(first))?.state, OPENING_STATES.OPENING);
  const second = randomUUID();
  assert.equal(await opening.arm(second), true);
  assert.equal((await opening.view(second))?.state, OPENING_STATES.ARMED);
  assert.equal((await opening.view(first))?.state, undefined);
});

void test('a grantless arm writes the single line an older build reads', async (t) => {
  const { environment, directory } = await tempHome();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const opening = desktopOpening(environment);
  const id = randomUUID();
  await opening.arm(id);
  await opening.begin(id);
  const paths = desktopOpeningPaths(environment);
  assert.equal(
    await readFile(paths.state, 'utf8'),
    OPENING_STATES.OPENING + id,
  );
  await opening.consume(id);
  assert.equal(await readFile(paths.state, 'utf8'), OPENING_STATES.USED + id);
});

void test('a used record written by an older build keeps its channel binding', async (t) => {
  const { environment, directory } = await tempHome();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const opening = desktopOpening(environment);
  const id = randomUUID();
  await opening.arm(id);
  const paths = desktopOpeningPaths(environment);
  const binding = {
    channelId: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    sellerNodeId: grant.sellerNodeId,
    requestId: 'ef'.repeat(16),
    baseAtomic: '0',
  };
  await writeFile(
    paths.state,
    OPENING_STATES.USED + id + '\n' + JSON.stringify(binding),
    { mode: 0o600 },
  );
  assert.equal((await opening.view(id))?.channelId, binding.channelId);
  assert.deepEqual(await opening.reference(id), binding);
});

void test('begin surfaces a private-file failure instead of claiming the grant was not begun', async (t) => {
  const { environment, directory } = await tempHome();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const opening = desktopOpening(environment);
  const id = randomUUID();
  await opening.arm(id, grant);
  const paths = desktopOpeningPaths(environment);
  await rm(paths.state);
  await mkdir(paths.state);
  await assert.rejects(opening.begin(id), { name: 'PrivateFileError' });
});

void test('grantMatchesRequest binds the seller, owner, pin, ceiling and question digest', () => {
  const request = {
    previousChannelId: grant.previousChannelId,
    sellerNodeId: grant.sellerNodeId,
    owner: grant.owner,
    maxAtomic: '50000',
    questionDigest: grant.questionDigest,
  };
  assert.equal(grantMatchesRequest(grant, request), true);
  assert.equal(
    grantMatchesRequest(grant, { ...request, maxAtomic: '50001' }),
    false,
  );
  assert.equal(
    grantMatchesRequest(grant, { ...request, questionDigest: 'ff'.repeat(32) }),
    false,
  );
  assert.equal(
    grantMatchesRequest(grant, { ...request, sellerNodeId: '99'.repeat(32) }),
    false,
  );
  assert.equal(
    grantMatchesRequest(grant, {
      ...request,
      owner: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    }),
    false,
  );
  assert.equal(
    grantMatchesRequest(grant, {
      ...request,
      previousChannelId: 'So11111111111111111111111111111111111111112',
    }),
    false,
  );
  assert.equal(
    grantMatchesRequest(grant, {
      sellerNodeId: request.sellerNodeId,
      owner: request.owner,
      maxAtomic: request.maxAtomic,
    }),
    true,
  );
});
