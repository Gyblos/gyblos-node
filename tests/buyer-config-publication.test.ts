import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import filesystem from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname } from 'node:path';
import { test, type TestContext } from 'node:test';

import {
  buyerConfigPaths,
  loadBuyerSelectionConfig,
} from '@gyblos/buyer/buyer-config-file';
import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { prepareDesktopBuyer } from '@gyblos/buyer/desktop-startup';
import { channelSettingsJson } from '@gyblos/buyer/sidecar-settings';
import { FILE_MODES, ROLE_FILES, rolePathIn } from '@gyblos/config';
import { repairBuyerConfig } from '@gyblos/node/buyer-config-file';
import { buildBuyerInit, initializeBuyer } from '@gyblos/node/buyer-init';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  acquireProcessLock,
  privateTemporaryPath,
} from '@gyblos/runtime/private-file';

import {
  legacyDocument,
  legacyHome,
  promoCode,
} from './support/buyer-config-fixtures';
import { answers, home, role } from './support/buyer-init';

const REFUSED = { code: BUYER_SELECTION_CODES.INVALID };
const NAME = ROLE_FILES.buyerConfig;

function inspected({
  directory,
  environment,
}: Awaited<ReturnType<typeof home>>) {
  const { config } = buyerConfigPaths(environment);
  return {
    environment,
    config,
    lock: rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.buyerInitLock),
    text: () => filesystem.readFile(config, 'utf8'),
    load: () => loadBuyerSelectionConfig(environment),
    names: async () =>
      (await filesystem.readdir(dirname(config)))
        .filter((name) => name.startsWith(NAME))
        .sort(),
    remove: () => filesystem.rm(directory, { recursive: true, force: true }),
  };
}

async function initialized(t: TestContext) {
  const fixture = await home();
  const rig = inspected(fixture);
  t.after(rig.remove);
  await initializeBuyer(answers(), {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  return rig;
}

function patched(t: TestContext, change: () => void) {
  const original = { ...filesystem };
  t.after(() => {
    Object.assign(filesystem, original);
    syncBuiltinESMExports();
  });
  change();
  syncBuiltinESMExports();
}

void test('settings left with their own temporary name keep every byte and load again', async (t) => {
  const { environment, config, text, load, names } = await initialized(t);
  const saved = await text();
  await filesystem.link(config, privateTemporaryPath(config));
  await assert.rejects(load(), REFUSED);
  await repairBuyerConfig(environment);
  assert.deepEqual(await names(), [NAME]);
  assert.equal(await text(), saved);
  await load();
});

void test('an app start that saves a new maximum repairs the settings under the lock it holds', async (t) => {
  const { environment, config, load, names } = await initialized(t);
  await filesystem.link(config, privateTemporaryPath(config));
  await prepareDesktopBuyer(
    { environment, prepareRole: async () => role() },
    '400000',
  );
  assert.deepEqual(await names(), [NAME]);
  assert.equal((await load())?.request.maxAtomic, '400000');
});

void test('settings with another second name, or with three, stay refused', async (t) => {
  for (const suffixes of [
    ['.old'],
    ['.0123456789abcdef.tmp'],
    [privateTemporaryPath(''), privateTemporaryPath('')],
  ]) {
    const { environment, config, load, names } = await initialized(t);
    for (const suffix of suffixes)
      await filesystem.link(config, config + suffix);
    const left = await names();
    await repairBuyerConfig(environment);
    assert.deepEqual(await names(), left);
    await assert.rejects(load(), REFUSED);
  }
});

void test('a live holder of the settings lock is not disturbed and the settings stay refused', async (t) => {
  const { environment, config, lock, load, names } = await initialized(t);
  await filesystem.link(config, privateTemporaryPath(config));
  const left = await names();
  const held = await acquireProcessLock(lock);
  await repairBuyerConfig(environment);
  await held.verify();
  assert.deepEqual(await names(), left);
  await assert.rejects(load(), REFUSED);
  await held.release();
  await repairBuyerConfig(environment);
  await load();
});

void test('readers of the settings never repair them', async (t) => {
  const { environment, config, load, names } = await initialized(t);
  await filesystem.link(config, privateTemporaryPath(config));
  const left = await names();
  await assert.rejects(load(), REFUSED);
  assert.equal(await channelSettingsJson(environment), undefined);
  assert.deepEqual(await names(), left);
});

void test('settings with one name cost one look and no lock', async (t) => {
  const { environment, config } = await initialized(t);
  const { lstat, open, link } = filesystem;
  const touched: string[] = [];
  patched(t, () => {
    filesystem.lstat = ((path: string, options: object) => {
      touched.push(path);
      return lstat(path, options);
    }) as typeof lstat;
    filesystem.open = (path, ...rest) => {
      touched.push(String(path));
      return open(path, ...rest);
    };
    filesystem.link = (from, to) => {
      touched.push(String(to));
      return link(from, to);
    };
  });
  await repairBuyerConfig(environment);
  assert.deepEqual(touched, [config]);
});

async function migrating(t: TestContext) {
  const rig = inspected(await legacyHome());
  t.after(rig.remove);
  const base = buildBuyerInit(answers());
  const { legacy } = buyerConfigPaths(rig.environment);
  await filesystem.writeFile(
    legacy,
    JSON.stringify(legacyDocument(base, base.session, await promoCode())),
    { mode: FILE_MODES.privateFile },
  );
  const { unlink } = filesystem;
  const turns: (() => Promise<unknown>)[] = [];
  patched(t, () => {
    filesystem.unlink = async (path) => {
      if (basename(String(path)).startsWith(`${NAME}.`))
        await turns.shift()?.();
      return unlink(path);
    };
  });
  return { ...rig, turns };
}

void test('a repair between the two steps of a migration leaves the migrated settings', async (t) => {
  const { environment, turns, load, names, text } = await migrating(t);
  let repaired: string[] = [];
  turns.push(async () => {
    assert.equal((await names()).length, 2);
    await repairBuyerConfig(environment);
    repaired = await names();
  });
  const migrated = await load();
  assert.deepEqual(repaired, [NAME]);
  assert.deepEqual(await names(), [NAME]);
  const saved = await text();
  assert.deepEqual(await load(), migrated);
  assert.equal(await text(), saved);
});

void test('a migration that removes its temporary name first makes the repair do nothing', async (t) => {
  const { environment, turns, load, names } = await migrating(t);
  const steps = new EventEmitter();
  const linked = once(steps, 'linked');
  const go = once(steps, 'go');
  turns.push(async () => {
    steps.emit('linked');
    await go;
  });
  const migration = load();
  await linked;
  let raced = false;
  turns.push(async () => {
    raced = true;
    steps.emit('go');
    await migration;
  });
  await repairBuyerConfig(environment);
  steps.emit('go');
  assert.ok(raced);
  assert.deepEqual(await names(), [NAME]);
  assert.deepEqual(await load(), await migration);
});
