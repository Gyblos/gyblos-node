import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';

import {
  channelSettingsJson,
  writeChannelTermsJson,
  writeWhenExhaustedJson,
} from '@gyblos/buyer/sidecar-settings';
import { NO_SPENDING_CAP_ATOMIC } from '@gyblos/config/batch-session';
import {
  parseChannelSettings,
  type WhenExhaustedSetting,
} from '@gyblos/desktop/channel-settings';
import { continueLimitToSelect } from '@gyblos/desktop/when-exhausted';
import { initializeBuyer } from '@gyblos/node/buyer-init';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import {
  parseBuyerSessionPolicy,
  poolDepositLimit,
  replacementConfigured,
} from '@gyblos/node/session-policy';

import { readBuyerConfig } from './support/buyer-config';
import { answers, home, role } from './support/buyer-init';

const { CONTINUE, ASK, STOP } = CHANNEL_WHEN_EXHAUSTED;
const DEPOSIT = '1000000';

async function buyer(t: TestContext) {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(
    { ...answers(), maxUsdc: '0.01' },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  const { environment, path } = fixture;
  return {
    choose: async (setting: WhenExhaustedSetting) =>
      assert.equal(
        await writeWhenExhaustedJson(environment, JSON.stringify(setting)),
        true,
      ),
    deposit: async (depositAtomic: string) =>
      assert.equal(
        await writeChannelTermsJson(
          environment,
          JSON.stringify({ automatic: true, depositAtomic }),
        ),
        0,
      ),
    settings: async () =>
      parseChannelSettings(
        JSON.parse((await channelSettingsJson(environment))!),
      ),
    session: async () =>
      (await readBuyerConfig<{ session: Record<string, unknown> }>(path))
        .session,
    text: () => readFile(path, 'utf8'),
  };
}

for (const mode of [ASK, STOP]) {
  void test(`a continue limit survives ${mode} and is selected again with continue`, async (t) => {
    const saved = await buyer(t);
    await saved.choose({ mode: CONTINUE, budgetAtomic: '5000000' });
    await saved.choose({ mode });
    await saved.choose({ mode: mode === ASK ? STOP : ASK });
    await saved.choose({ mode });
    const settings = await saved.settings();
    assert.equal(settings?.whenExhausted, mode);
    assert.equal(settings?.continueBudgetAtomic, null);
    const budgetAtomic = continueLimitToSelect(settings, DEPOSIT);
    assert.equal(budgetAtomic, '5000000');
    await saved.choose({ mode: CONTINUE, budgetAtomic });
    assert.deepEqual(await saved.settings(), {
      whenExhausted: CONTINUE,
      continueBudgetAtomic: '5000000',
      maxChannels: 5,
    });
  });

  void test(`a continue limit kept under ${mode} authorizes no replacement by itself`, async (t) => {
    const saved = await buyer(t);
    await saved.choose({ mode: CONTINUE, budgetAtomic: '5000000' });
    await saved.choose({ mode });
    const policy = parseBuyerSessionPolicy(await saved.session());
    assert.equal(policy.renewalBudgetAtomic, undefined);
    assert.equal(poolDepositLimit(policy), undefined);
    assert.equal(replacementConfigured(policy), mode === ASK);
  });

  void test(`no continue limit stays no limit through ${mode}, also after an earlier limit`, async (t) => {
    const saved = await buyer(t);
    await saved.choose({ mode: CONTINUE, budgetAtomic: '5000000' });
    await saved.choose({
      mode: CONTINUE,
      budgetAtomic: NO_SPENDING_CAP_ATOMIC,
    });
    await saved.choose({ mode });
    assert.doesNotMatch(await saved.text(), /continue_budget_usdc/);
    assert.equal(
      continueLimitToSelect(await saved.settings(), DEPOSIT),
      NO_SPENDING_CAP_ATOMIC,
    );
  });
}

void test('a kept limit below a raised deposit comes back as one deposit, never as no limit', async (t) => {
  const saved = await buyer(t);
  await saved.deposit('100000');
  await saved.choose({ mode: CONTINUE, budgetAtomic: '500000' });
  await saved.choose({ mode: ASK });
  await saved.deposit(DEPOSIT);
  const budgetAtomic = continueLimitToSelect(await saved.settings(), DEPOSIT);
  assert.equal(budgetAtomic, DEPOSIT);
  await saved.choose({ mode: CONTINUE, budgetAtomic });
});

void test('a kept limit is refused where it is not a valid amount or continue is on', () => {
  const policy = { depositAtomic: DEPOSIT, lifetimeMs: 3600000 };
  for (const extra of [
    { whenExhausted: ASK, savedRenewalBudgetAtomic: '0' },
    { whenExhausted: ASK, savedRenewalBudgetAtomic: '1.5' },
    {
      whenExhausted: CONTINUE,
      renewalBudgetAtomic: '5000000',
      savedRenewalBudgetAtomic: '5000000',
    },
    { savedRenewalBudgetAtomic: '5000000' },
  ])
    assert.throws(() => parseBuyerSessionPolicy({ ...policy, ...extra }));
  for (const savedContinueBudgetAtomic of ['0', '-1', 5])
    assert.equal(
      parseChannelSettings({
        whenExhausted: ASK,
        continueBudgetAtomic: null,
        savedContinueBudgetAtomic,
        maxChannels: 5,
      }),
      undefined,
    );
});
