import assert from 'node:assert/strict';
import test from 'node:test';

import { DEVNET, DEVNET_USDC, MAINNET } from '@gyblos/config/network';
import { desktopBuyerFailure } from '@gyblos/desktop/buyer-error';
import { responseDetailsAvailable } from '@gyblos/desktop/chat-state';
import { CHAT_FAILURE, chatFailureReason } from '@gyblos/desktop/constants';
import {
  channelDepositError,
  fundingBlocksSend,
  knownShortRenewal,
  pinnedFundingNotice,
  shortWalletNotice,
  shortWalletRefreshed,
} from '@gyblos/desktop/funding-model';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { createX402Handlers } from '@gyblos/desktop/x402-handlers';
import {
  channelTermsRefusal,
  PaidSellerLimitError,
  X402_ACTION,
} from '@gyblos/desktop/x402-model';
import { automaticBuyer } from '@gyblos/desktop/x402-startup';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { BUYER_API, BUYER_SIDECAR_EXIT } from '@gyblos/protocol/buyer-api';

import { devnetClient } from './support/desktop-network';

const payer = '11111111111111111111111111111111';

function channels(terms: Record<string, unknown>, policyId: string) {
  return { action: X402_ACTION.CONFIGURE_CHANNELS, policyId, ...terms };
}
function runtime(maxAtomic = '0') {
  let starts = 0;
  const writes: unknown[] = [];
  let saved: string | undefined;
  const budget = new X402Budget({
    read: async () => saved,
    write: async (text) => {
      saved = text;
    },
  });
  const checked = {
    version: 1,
    policyId: '00000000-0000-4000-8000-000000000001',
    model: 'qwen3-0.6b',
    maxTokens: 128,
    maxAtomic,
    network: DEVNET,
    mint: DEVNET_USDC,
    payer,
    depositAtomic: '1000000',
    lifetimeMs: 3600000,
  };
  const client = devnetClient(budget, async () => Response.json(checked));
  let stopped = 0;
  const buyer = automaticBuyer(
    {
      start: async () => {
        starts++;
        return {
          url: 'http://127.0.0.1:8090/v1/chat/completions',
          token: 'synthetic-private-token',
        };
      },
      stop: async () => {},
      stopWhenIdle: async () => {
        stopped++;
        return true;
      },
      setChannelTerms: async (terms) => {
        writes.push(terms);
        Object.assign(checked, {
          depositAtomic: terms.depositAtomic,
          policyId: '00000000-0000-4000-8000-000000000002',
        });
      },
      close: async () => {},
    },
    client,
    budget,
  );
  return {
    buyer,
    budget,
    client,
    checked,
    writes,
    starts: () => starts,
    stopped: () => stopped,
  };
}

void test('Settings saves automatic opening and the deposit through the idle managed buyer, then reconnects', async () => {
  const r = runtime();
  await r.buyer.start();
  const first = r.client.policy()!;
  assert.equal(
    await r.buyer.configureChannels(
      channels({ automatic: false, depositAtomic: '250000' }, first.policyId),
    ),
    true,
  );
  assert.deepEqual(r.writes, [{ automatic: false, depositAtomic: '250000' }]);
  assert.equal(r.stopped(), 1);
  assert.equal(r.starts(), 2);
  assert.equal(r.client.policy()?.depositAtomic, '250000');
  await assert.rejects(async () =>
    r.buyer.configureChannels(
      channels({ automatic: true, depositAtomic: '1000000' }, first.policyId),
    ),
  );
  for (const depositAtomic of ['9999', '1000001'])
    await assert.rejects(
      async () =>
        r.buyer.configureChannels(
          channels(
            { automatic: true, depositAtomic },
            r.client.policy()!.policyId,
          ),
        ),
      /0\.01 to 1 USDC/,
    );
  for (const input of [
    { automatic: 'false', depositAtomic: '250000' },
    { automatic: false, depositAtomic: '0.25' },
    { automatic: false, depositAtomic: 250000 },
  ])
    await assert.rejects(async () =>
      r.buyer.configureChannels(channels(input, r.client.policy()!.policyId)),
    );
  assert.equal(
    r.buyer.configureChannels({ action: X402_ACTION.CONFIGURE_PAID }),
    false,
  );
  assert.equal(r.writes.length, 1);
  assert.equal(r.stopped(), 1);
  await r.buyer.close();
});

void test('Settings cannot change channel terms under an active chat budget', async () => {
  const r = runtime('500');
  await r.buyer.start();
  const policy = r.client.policy()!;
  await r.budget.authorize(policy, '1000');
  await assert.rejects(
    async () =>
      r.buyer.configureChannels(
        channels(
          { automatic: false, depositAtomic: '1000000' },
          policy.policyId,
        ),
      ),
    /Finish the current chat budget/,
  );
  assert.deepEqual(r.writes, []);
  assert.equal(r.stopped(), 0);
  await r.buyer.close();
});

void test('the renderer channel action reaches only the managed buyer', async () => {
  const budget = new X402Budget({
    read: async () => undefined,
    write: async () => {},
  });
  const client = devnetClient(budget);
  const frame = {};
  const calls: unknown[] = [];
  const handle = createX402Handlers(
    client,
    budget,
    { contents: frame, mainFrame: () => frame, destroyed: () => false },
    async () => {},
    {
      start: async () => {},
      configureChannels: (input) => {
        calls.push(input);
        return (
          input.action === X402_ACTION.CONFIGURE_CHANNELS &&
          Promise.resolve(true)
        );
      },
    },
  );
  const input = channels(
    { automatic: false, depositAtomic: '250000' },
    '00000000-0000-4000-8000-000000000001',
  );
  const result = await handle({ sender: frame, senderFrame: frame }, [input]);
  assert.equal(result.error, undefined);
  assert.deepEqual(calls, [input]);
  const other = await handle({ sender: frame, senderFrame: {} }, [input]).catch(
    () => null,
  );
  assert.equal(other, null);
  assert.equal(calls.length, 1);
});

void test('a short wallet refusal becomes an in-chat failure that was never sent', () => {
  const failure = desktopBuyerFailure(
    {
      code: PAID_BUYER_CODES.INSUFFICIENT_WALLET_BALANCE,
      [BUYER_API.NEVER_SENT_FIELD]: true,
    },
    {
      version: 1,
      policyId: '00000000-0000-4000-8000-000000000001',
      model: 'qwen3-0.6b',
      maxTokens: 128,
      maxAtomic: '10000',
      network: DEVNET,
      mint: DEVNET_USDC,
      payer,
    },
  );
  assert.equal('code' in failure && failure.code, CHAT_FAILURE.WALLET_SHORT);
  assert.equal('neverSent' in failure && failure.neverSent, true);
  assert.equal(
    chatFailureReason(PAID_BUYER_CODES.INSUFFICIENT_WALLET_BALANCE),
    CHAT_FAILURE.WALLET_SHORT,
  );
});

void test('the short wallet message states the deposit, the balance and the network without rounding up', () => {
  assert.equal(
    shortWalletNotice('1000000', '200000', MAINNET),
    'Not enough USDC to open a channel: need 1.00, you have 0.20 (mainnet). Your draft is kept.',
  );
  assert.equal(
    shortWalletNotice('250000', '199999', DEVNET),
    'Not enough USDC to open a channel: need 0.25, you have 0.199999 (testnet). Your draft is kept.',
  );
  assert.equal(
    shortWalletRefreshed('2000000', MAINNET),
    'Balance refreshed: 2.00 USDC (mainnet) — enough to open a channel. Your draft is kept.',
  );
});

void test('a known short wallet no longer blocks a paid send before the buyer answers', () => {
  const policy = { payer, maxAtomic: '10000', depositAtomic: '1000000' };
  const wallet = {
    network: DEVNET,
    payer,
    channelRemainingAtomic: null,
    faucetAvailable: true,
    balanceAtomic: '999999',
  };
  assert.equal(pinnedFundingNotice(wallet, policy), undefined);
  assert.ok(pinnedFundingNotice({ ...wallet, balanceAtomic: null }, policy));
  const renewal = {
    ...wallet,
    channelRemainingAtomic: '5000',
    renewalDepositAtomic: '1000000',
    balanceAtomic: '5000',
  };
  assert.ok(pinnedFundingNotice(renewal, policy));
  assert.equal(knownShortRenewal([wallet, null]), false);
  assert.equal(knownShortRenewal([wallet, renewal]), true);
  assert.equal(fundingBlocksSend(true), false);
  assert.equal(fundingBlocksSend(false), false);
  assert.equal(fundingBlocksSend(null), true);
});

void test('the deposit field accepts 0.01 to 1 USDC', () => {
  assert.equal(channelDepositError('0.25'), '');
  assert.equal(channelDepositError('1'), '');
  assert.equal(channelDepositError('0.01'), '');
  for (const value of ['2', '0.001', '0'])
    assert.equal(
      channelDepositError(value),
      'Enter an amount from 0.01 to 1 USDC.',
    );
  assert.equal(channelDepositError('abc'), 'Enter a valid USDC amount.');
});

void test('the never-sent short wallet turn has no response details to open', () => {
  assert.equal(
    responseDetailsAvailable({ failureReason: CHAT_FAILURE.WALLET_SHORT }),
    false,
  );
  for (const failureReason of [undefined, CHAT_FAILURE.DECLINED])
    assert.equal(responseDetailsAvailable({ failureReason }), true);
});

void test('Settings refuses a deposit below the maximum per response', async () => {
  const r = runtime('500000');
  await r.buyer.start();
  await assert.rejects(
    async () =>
      r.buyer.configureChannels(
        channels(
          { automatic: true, depositAtomic: '250000' },
          r.client.policy()!.policyId,
        ),
      ),
    /maximum per response exceeds the channel deposit/,
  );
  assert.deepEqual(r.writes, []);
  assert.equal(r.stopped(), 0);
  await r.buyer.close();
});

void test('Settings turns automatic opening off without changing a deposit below the maximum per response', async () => {
  const r = runtime('500000');
  r.checked.depositAtomic = '250000';
  await r.buyer.start();
  assert.equal(
    await r.buyer.configureChannels(
      channels(
        { automatic: false, depositAtomic: '250000' },
        r.client.policy()!.policyId,
      ),
    ),
    true,
  );
  assert.deepEqual(r.writes, [{ automatic: false, depositAtomic: '250000' }]);
  await r.buyer.close();
});

void test('Settings explains an open-channel deposit refusal instead of a startup failure', () => {
  const refusal = channelTermsRefusal(BUYER_SIDECAR_EXIT.OPEN_CHANNEL_DEPOSIT);
  assert.ok(refusal instanceof PaidSellerLimitError);
  assert.match(refusal.message, /open channel/);
  assert.equal(channelTermsRefusal(1), undefined);
  assert.equal(channelTermsRefusal(null), undefined);
});

void test('a known short seller switch still blocks before sending, as on develop', () => {
  const policy = { payer, maxAtomic: '10000', depositAtomic: '1000000' };
  const short = {
    network: DEVNET,
    payer,
    channelRemainingAtomic: null,
    faucetAvailable: true,
    balanceAtomic: '5000',
    replacementAtomic: '20000',
  };
  assert.equal(knownShortRenewal([short]), true);
  assert.ok(pinnedFundingNotice(short, policy));
});
