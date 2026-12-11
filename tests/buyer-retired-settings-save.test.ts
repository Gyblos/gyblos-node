import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';

import {
  setBuyerChannelTerms,
  setBuyerMaxChannels,
  setBuyerWhenExhausted,
} from '@gyblos/buyer/auto-settings';
import {
  buyerConfigPaths,
  loadBuyerSelectionConfig,
} from '@gyblos/buyer/buyer-config-file';
import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { prepareDesktopBuyer } from '@gyblos/buyer/desktop-startup';
import { setPromoCode } from '@gyblos/buyer/promo-settings';
import { FILE_MODES, ROLE_FILES, rolePathIn } from '@gyblos/config';
import {
  buildBuyerInit,
  initializeBuyer,
  type BuyerInitAnswers,
} from '@gyblos/node/buyer-init';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { acquireProcessLock } from '@gyblos/runtime/private-file';

import { readBuyerConfig } from './support/buyer-config';
import {
  legacyDocument,
  legacyHome,
  promoCode,
} from './support/buyer-config-fixtures';
import { answers, home, owner, role } from './support/buyer-init';

type Config = ReturnType<typeof buildBuyerInit>;

const RETIRED = [
  {
    key: 'channel_id',
    line: `channel_id = "${owner}"`,
    code: BUYER_SELECTION_CODES.CHANNEL_ID_RETIRED,
    notice: /^Removed the retired channel_id setting\.$/m,
  },
  {
    key: 'total_deposit_usdc',
    line: 'total_deposit_usdc = "2"',
    code: BUYER_SELECTION_CODES.TOTAL_DEPOSIT_RETIRED,
    notice:
      /^Removed the retired total_deposit_usdc setting\. The continue limit \(continue_budget_usdc, default 5 USDC\) now bounds open deposits\.$/m,
  },
] as const;

async function retiredHome(
  t: TestContext,
  line: string,
  input: BuyerInitAnswers = { ...answers(), maxUsdc: '0.01' },
) {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(input, {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  const clean = await readBuyerConfig<Config>(fixture.path);
  const text = await readFile(fixture.path, 'utf8');
  await writeFile(
    fixture.path,
    text.replace('lifetime_ms', `${line}\nlifetime_ms`),
    { mode: FILE_MODES.privateFile },
  );
  return { ...fixture, clean, text };
}

async function saved(path: string, key: string) {
  assert.doesNotMatch(await readFile(path, 'utf8'), new RegExp(key));
  return readBuyerConfig<Config>(path);
}

for (const retired of RETIRED) {
  void test(`buyer start still refuses ${retired.key} and every settings save removes it`, async (t) => {
    const stop = await retiredHome(t, retired.line);
    await assert.rejects(loadBuyerSelectionConfig(stop.environment), {
      code: retired.code,
    });
    await setBuyerWhenExhausted(stop.environment, {
      mode: CHANNEL_WHEN_EXHAUSTED.STOP,
    });
    const withoutContinuation: Record<string, unknown> = {
      ...stop.clean.session,
    };
    delete withoutContinuation.renewalBudgetAtomic;
    assert.deepEqual(await saved(stop.path, retired.key), {
      ...stop.clean,
      session: {
        ...withoutContinuation,
        whenExhausted: CHANNEL_WHEN_EXHAUSTED.STOP,
      },
    });
    await loadBuyerSelectionConfig(stop.environment);

    const channels = await retiredHome(t, retired.line);
    await setBuyerMaxChannels(channels.environment, 3);
    assert.deepEqual(await saved(channels.path, retired.key), {
      ...channels.clean,
      session: { ...channels.clean.session, maxChannels: 3 },
    });

    const terms = await retiredHome(t, retired.line);
    await setBuyerChannelTerms(terms.environment, {
      automatic: false,
      depositAtomic: terms.clean.session.depositAtomic,
    });
    assert.deepEqual(await saved(terms.path, retired.key), {
      ...terms.clean,
      session: { ...terms.clean.session, automaticChannels: false },
    });

    const promo = await retiredHome(t, retired.line);
    await setPromoCode(promo.environment, null);
    assert.deepEqual(await saved(promo.path, retired.key), promo.clean);

    const desktop = await retiredHome(t, retired.line);
    await prepareDesktopBuyer(
      { environment: desktop.environment, prepareRole: async () => role() },
      '20000',
    );
    assert.deepEqual(await saved(desktop.path, retired.key), {
      ...desktop.clean,
      request: { ...desktop.clean.request, maxAtomic: '20000' },
    });
  });

  void test(`the gyblos buyer settings commands save over ${retired.key}`, async (t) => {
    const run = (environment: Record<string, string>, ...args: string[]) =>
      spawnSync(
        process.execPath,
        ['--import', 'tsx', 'apps/node/src/bin.ts', 'buyer', ...args],
        { env: { ...process.env, ...environment }, encoding: 'utf8' },
      );
    const exhausted = await retiredHome(t, retired.line);
    const ask = run(exhausted.environment, 'when-exhausted', 'ask');
    assert.equal(ask.status, 0, ask.stderr);
    assert.match(ask.stdout, retired.notice);
    assert.equal(
      (await saved(exhausted.path, retired.key)).session.whenExhausted,
      CHANNEL_WHEN_EXHAUSTED.ASK,
    );
    const auto = await retiredHome(t, retired.line, {
      ...answers(),
      sellerNodeId: '',
      sellerOwner: '',
      maxUsdc: '0.01',
    });
    const off = run(auto.environment, 'auto', 'off');
    assert.equal(off.status, 0, off.stderr);
    assert.match(off.stdout, retired.notice);
    assert.deepEqual(await saved(auto.path, retired.key), auto.clean);
    const channels = await retiredHome(t, retired.line);
    const most = run(channels.environment, 'max-channels', '2');
    assert.equal(most.status, 0, most.stderr);
    assert.match(most.stdout, retired.notice);
    const promo = await retiredHome(t, retired.line);
    const code = run(promo.environment, 'code', 'off');
    assert.equal(code.status, 0, code.stderr);
    assert.match(code.stdout, retired.notice);
    const clean = run(channels.environment, 'max-channels', '3');
    assert.equal(clean.status, 0, clean.stderr);
    assert.doesNotMatch(clean.stdout, /retired/);
  });

  void test(`an ordinary desktop start removes ${retired.key} and keeps every other setting`, async (t) => {
    const desktop = await retiredHome(t, retired.line);
    await assert.rejects(loadBuyerSelectionConfig(desktop.environment), {
      code: retired.code,
    });
    await prepareDesktopBuyer({
      environment: desktop.environment,
      prepareRole: async () => assert.fail('The buyer home already exists'),
    });
    assert.equal(await readFile(desktop.path, 'utf8'), desktop.text);
    assert.deepEqual(await saved(desktop.path, retired.key), desktop.clean);
    await loadBuyerSelectionConfig(desktop.environment);
  });

  void test(`a settings save reports that it removed ${retired.key}`, async (t) => {
    const channels = await retiredHome(t, retired.line);
    assert.deepEqual(await setBuyerMaxChannels(channels.environment, 3), [
      retired.key,
    ]);
    assert.deepEqual(await setBuyerMaxChannels(channels.environment, 4), []);
    const promo = await retiredHome(t, retired.line);
    assert.deepEqual(await setPromoCode(promo.environment, null), [
      retired.key,
    ]);
  });
}

void test('a settings save migrates an older selection.json without its retired channel fields', async (t) => {
  const base = buildBuyerInit({ ...answers(), maxUsdc: '0.01' });
  for (const retired of [
    { fundedChannelId: owner },
    { totalDepositAtomic: '2000000' },
  ]) {
    const fixture = await legacyHome();
    t.after(() => rm(fixture.directory, { recursive: true, force: true }));
    const paths = buyerConfigPaths(fixture.environment);
    const session = {
      depositAtomic: base.session.depositAtomic,
      lifetimeMs: base.session.lifetimeMs,
    };
    await writeFile(
      paths.legacy,
      JSON.stringify(
        legacyDocument(base, { ...session, ...retired }, await promoCode()),
      ),
      { mode: FILE_MODES.privateFile },
    );
    await setBuyerMaxChannels(fixture.environment, 2);
    const config = await loadBuyerSelectionConfig(fixture.environment);
    assert.equal(config?.session?.maxChannels, 2);
    const text = await readFile(paths.config, 'utf8');
    assert.doesNotMatch(text, /channel_id|total_deposit/);
  }
});

void test('an ordinary desktop start migrates an older selection.json without its retired channel fields', async (t) => {
  const base = buildBuyerInit({ ...answers(), maxUsdc: '0.01' });
  for (const retired of [
    { fundedChannelId: owner },
    { totalDepositAtomic: '2000000' },
  ]) {
    const fixture = await legacyHome();
    t.after(() => rm(fixture.directory, { recursive: true, force: true }));
    const paths = buyerConfigPaths(fixture.environment);
    const session = {
      depositAtomic: base.session.depositAtomic,
      lifetimeMs: base.session.lifetimeMs,
    };
    const code = await promoCode();
    await writeFile(
      paths.legacy,
      JSON.stringify(legacyDocument(base, { ...session, ...retired }, code)),
      { mode: FILE_MODES.privateFile },
    );
    await prepareDesktopBuyer({
      environment: fixture.environment,
      prepareRole: async () => assert.fail('The buyer home already exists'),
    });
    assert.doesNotMatch(
      await readFile(paths.config, 'utf8'),
      /channel_id|total_deposit/,
    );
    const other = await legacyHome();
    t.after(() => rm(other.directory, { recursive: true, force: true }));
    await writeFile(
      buyerConfigPaths(other.environment).legacy,
      JSON.stringify(legacyDocument(base, session, code)),
      { mode: FILE_MODES.privateFile },
    );
    assert.deepEqual(
      await loadBuyerSelectionConfig(fixture.environment),
      await loadBuyerSelectionConfig(other.environment),
    );
  }
});

void test('an ordinary desktop start leaves settings without retired keys untouched', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(answers(), {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  const text = await readFile(fixture.path, 'utf8');
  const before = await stat(fixture.path);
  await prepareDesktopBuyer({
    environment: fixture.environment,
    prepareRole: async () => assert.fail('The buyer home already exists'),
  });
  assert.equal(await readFile(fixture.path, 'utf8'), text);
  assert.equal((await stat(fixture.path)).mtimeMs, before.mtimeMs);
});

void test('a settings command that fails leaves an older selection.json unmigrated', async (t) => {
  const base = buildBuyerInit({ ...answers(), maxUsdc: '0.01' });
  const fixture = await legacyHome();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const paths = buyerConfigPaths(fixture.environment);
  const legacy = JSON.stringify(
    legacyDocument(
      base,
      {
        depositAtomic: base.session.depositAtomic,
        lifetimeMs: base.session.lifetimeMs,
        totalDepositAtomic: '2000000',
      },
      await promoCode(),
    ),
  );
  await writeFile(paths.legacy, legacy, { mode: FILE_MODES.privateFile });
  await assert.rejects(
    setBuyerWhenExhausted(fixture.environment, {
      mode: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      budgetAtomic: '1',
    }),
  );
  await assert.rejects(readFile(paths.config, 'utf8'), { code: 'ENOENT' });
  assert.equal(await readFile(paths.legacy, 'utf8'), legacy);
});

void test('a desktop paid maximum that fails leaves an older selection.json unmigrated', async (t) => {
  const base = buildBuyerInit({ ...answers(), maxUsdc: '0.01' });
  const fixture = await legacyHome();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const paths = buyerConfigPaths(fixture.environment);
  const legacy = JSON.stringify(
    legacyDocument(
      base,
      {
        depositAtomic: base.session.depositAtomic,
        lifetimeMs: base.session.lifetimeMs,
        totalDepositAtomic: '2000000',
      },
      await promoCode(),
    ),
  );
  await writeFile(paths.legacy, legacy, { mode: FILE_MODES.privateFile });
  await assert.rejects(
    prepareDesktopBuyer(
      { environment: fixture.environment, prepareRole: async () => role() },
      '20000',
      null,
    ),
  );
  await assert.rejects(readFile(paths.config, 'utf8'), { code: 'ENOENT' });
  assert.equal(await readFile(paths.legacy, 'utf8'), legacy);
});

void test('an ordinary desktop start without retired settings does not wait for a settings command holding the lock', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const options = {
    environment: fixture.environment,
    prepareRole: async () => role(),
  };
  await initializeBuyer({ ...answers(), maxUsdc: '0.01' }, options);
  const lock = await acquireProcessLock(
    rolePathIn(fixture.environment, P2P_ROLES.BUYER, ROLE_FILES.buyerInitLock),
  );
  try {
    await prepareDesktopBuyer(options);
  } finally {
    await lock.release();
  }
  assert.ok(await loadBuyerSelectionConfig(fixture.environment));
});
