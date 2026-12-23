import assert from 'node:assert/strict';
import test from 'node:test';

import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import type { EngineInput, EngineResult } from '@gyblos/protocol/engine';

import { buyerChannel } from '../support/buyer-channel';
import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { PAID_ACCEPTANCE } from '../support/paid-acceptance-constants';
import { paidAcceptanceMeter } from '../support/paid-acceptance-engine';
import { retireChannelAsAdvanced } from '../support/retire-channel-advanced';
import { buyerClient } from '../support/session-product-client';
import { sessionProductHost } from '../support/session-product-host';

const deadline = () => AbortSignal.timeout(30000);

void test(
  'a question for a busy seller with an established replacement channel waits for its turn',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 90000 },
  async (t) => {
    const request = globalThis.fetch;
    let served = 0;
    let holdStarted = () => {};
    const inferenceStarted = new Promise<void>((resolve) => {
      holdStarted = resolve;
    });
    const host = await sessionProductHost(undefined, undefined, {
      meter: paidAcceptanceMeter,
      observe: () => {},
      generate: async (input: EngineInput): Promise<EngineResult> => {
        served++;
        const text = served === 1 ? PAID_ACCEPTANCE.text : 'brief';
        await input.onText?.(text);
        if (served === 3) {
          holdStarted();
          await new Promise((resolve) => setTimeout(resolve, 600));
        }
        return {
          text,
          finishReason: ENGINE_DONE_REASONS.STOP,
          usage: {
            inputTokens: 2,
            outputTokens: [...text].length,
            inputDurationNs: 0,
            outputDurationNs: 0,
            totalDurationNs: 0,
            loadDurationNs: 0,
          },
        };
      },
    });
    t.after(host.close);
    const first = await buyerClient(host, request, '50000');
    const second = await buyerClient(host, request, '50000');
    const opened = await first.ask(64, deadline());
    assert.equal(opened.status, 200, await opened.clone().text());
    const stored = await buyerChannel();
    assert.ok(stored?.snapshot.channelId);
    const retired = stored.snapshot.channelId;
    retireChannelAsAdvanced(host)(stored);
    await host.restartBuyer();
    const established = await first.ask(64, deadline());
    assert.equal(established.status, 200, await established.clone().text());
    const replacement = (await buyerChannel())?.snapshot.channelId;
    assert.ok(replacement);
    assert.notEqual(replacement, retired);
    const holder = first.ask(64, deadline());
    await inferenceStarted;
    const loser = await second.ask(64, deadline());
    const loserText = await loser.clone().text();
    assert.equal((await holder).status, 200);
    assert.equal(loser.status, 200, loserText);
    assert.equal(served, 4);
    assert.equal((await buyerChannel())?.snapshot.channelId, replacement);
  },
);
